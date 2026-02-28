package webrtc

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/domain"
	"github.com/observer/teatime/internal/pubsub"
)

// RingingTimeout is how long a call rings before being marked as missed.
const RingingTimeout = 45 * time.Second

// CallManager is the single source of truth for all active calls,
// replacing the dual-tracking in Manager.rooms and SFU.rooms.
// It owns call lifecycle (create, join, leave, end), call logging,
// and incoming call notifications. Signaling (offer/answer/ICE) is
// still handled by CallHandler (P2P) and SFUHandler (SFU).
type CallManager struct {
	calls    map[uuid.UUID]*ActiveCall // roomID → call
	mu       sync.RWMutex
	config   *Config
	convRepo *database.ConversationRepository
	callRepo *database.CallRepository
	pubsub   pubsub.PubSub
	logger   *slog.Logger

	// Cancel functions for ringing timers, keyed by roomID.
	ringingTimers   map[uuid.UUID]context.CancelFunc
	ringingTimersMu sync.Mutex
}

// ActiveCall is the in-memory representation of a live call.
type ActiveCall struct {
	RoomID    uuid.UUID
	CallLogID uuid.UUID
	Mode      domain.CallMode
	Initiator uuid.UUID
	Members   map[uuid.UUID]string // userID → username
	CreatedAt time.Time
	mu        sync.RWMutex
}

// NewCallManager creates a new unified call manager.
func NewCallManager(
	cfg *Config,
	convRepo *database.ConversationRepository,
	callRepo *database.CallRepository,
	ps pubsub.PubSub,
	logger *slog.Logger,
) *CallManager {
	return &CallManager{
		calls:         make(map[uuid.UUID]*ActiveCall),
		config:        cfg,
		convRepo:      convRepo,
		callRepo:      callRepo,
		pubsub:        ps,
		logger:        logger.With("component", "call_manager"),
		ringingTimers: make(map[uuid.UUID]context.CancelFunc),
	}
}

// GetConfig returns the ICE server configuration.
func (cm *CallManager) GetConfig() *Config {
	return cm.config
}

// GetCall returns an active call for a room, or nil.
func (cm *CallManager) GetCall(roomID uuid.UUID) *ActiveCall {
	cm.mu.RLock()
	defer cm.mu.RUnlock()
	return cm.calls[roomID]
}

// StartCall creates a new active call for a room.
// It creates the DB call log, adds the initiator as participant, broadcasts
// the incoming call to other conversation members, and starts a ringing timer.
func (cm *CallManager) StartCall(
	ctx context.Context,
	roomID uuid.UUID,
	initiator *SignalingContext,
	mode domain.CallMode,
	callType string,
) (*ActiveCall, error) {
	cm.mu.Lock()
	// Clean up any stale call for this room
	if existing, ok := cm.calls[roomID]; ok {
		cm.logger.Warn("cleaning up stale call before starting new one",
			"room_id", roomID, "old_call_id", existing.CallLogID)
		cm.endCallLocked(ctx, roomID)
	}

	call := &ActiveCall{
		RoomID:    roomID,
		Mode:      mode,
		Initiator: initiator.UserID,
		Members:   map[uuid.UUID]string{initiator.UserID: initiator.Username},
		CreatedAt: time.Now(),
	}
	cm.calls[roomID] = call
	cm.mu.Unlock()

	// Clean up any dangling DB calls for this room
	if cm.callRepo != nil {
		activeCallID, err := cm.callRepo.GetActiveCallID(ctx, roomID)
		if err == nil && activeCallID != uuid.Nil {
			cm.logger.Warn("ending dangling DB call", "room_id", roomID, "call_id", activeCallID)
			_ = cm.callRepo.EndCall(ctx, activeCallID)
		}
	}

	// Create call log in DB
	if cm.callRepo != nil {
		ct := database.CallTypeVideo
		if callType == "audio" {
			ct = database.CallTypeAudio
		}
		callLog, err := cm.callRepo.CreateCallLog(ctx, roomID, initiator.UserID, ct)
		if err != nil {
			cm.logger.Error("failed to create call log", "error", err)
		} else {
			call.mu.Lock()
			call.CallLogID = callLog.ID
			call.mu.Unlock()

			_ = cm.callRepo.AddParticipant(ctx, callLog.ID, initiator.UserID)
		}
	}

	// Broadcast incoming call to other conversation members
	cm.broadcastIncomingCall(ctx, roomID, call.getCallLogID(), initiator, callType)

	// Start ringing timeout
	cm.startRingingTimer(ctx, roomID, call.getCallLogID(), initiator.UserID)

	return call, nil
}

// JoinCall adds a participant to an existing call.
// Returns the ActiveCall and whether this user is the initiator.
func (cm *CallManager) JoinCall(
	ctx context.Context,
	roomID uuid.UUID,
	user *SignalingContext,
) (*ActiveCall, bool, error) {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()

	if !exists {
		return nil, false, &CallError{Code: "no_call", Message: "No active call in this room"}
	}

	call.mu.Lock()
	_, alreadyIn := call.Members[user.UserID]
	if !alreadyIn {
		call.Members[user.UserID] = user.Username
	}
	memberCount := len(call.Members)
	callLogID := call.CallLogID
	call.mu.Unlock()

	isInitiator := call.Initiator == user.UserID

	// Cancel ringing timer since someone answered
	if !isInitiator {
		cm.cancelRingingTimer(roomID)
	}

	// Update DB
	if cm.callRepo != nil && callLogID != uuid.Nil && !alreadyIn {
		_ = cm.callRepo.AddParticipant(ctx, callLogID, user.UserID)
		// Start the call when the second person joins
		if memberCount == 2 {
			_ = cm.callRepo.StartCall(ctx, callLogID)
		}
	}

	return call, isInitiator, nil
}

// LeaveCall removes a participant from a call.
// If the call becomes empty, it ends it.
func (cm *CallManager) LeaveCall(ctx context.Context, roomID, userID uuid.UUID) {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()

	if !exists {
		return
	}

	call.mu.Lock()
	delete(call.Members, userID)
	remaining := len(call.Members)
	callLogID := call.CallLogID
	call.mu.Unlock()

	if remaining == 0 {
		cm.endCall(ctx, roomID, callLogID)
	}
}

// HandleDisconnect cleans up a user from any calls they're in.
func (cm *CallManager) HandleDisconnect(ctx context.Context, userID uuid.UUID) {
	cm.mu.RLock()
	var roomsToLeave []uuid.UUID
	for roomID, call := range cm.calls {
		call.mu.RLock()
		if _, ok := call.Members[userID]; ok {
			roomsToLeave = append(roomsToLeave, roomID)
		}
		call.mu.RUnlock()
	}
	cm.mu.RUnlock()

	for _, roomID := range roomsToLeave {
		cm.logger.Info("cleaning up disconnected user from call",
			"user_id", userID, "room_id", roomID)
		cm.LeaveCall(ctx, roomID, userID)
	}
}

// CancelCall cancels a ringing call (caller hung up before answer).
func (cm *CallManager) CancelCall(ctx context.Context, roomID uuid.UUID, callerID uuid.UUID) error {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()

	if !exists {
		return &CallError{Code: "no_call", Message: "No active call to cancel"}
	}

	if call.Initiator != callerID {
		return &CallError{Code: "not_initiator", Message: "Only the caller can cancel"}
	}

	callLogID := call.getCallLogID()

	// Update DB status to cancelled
	if cm.callRepo != nil && callLogID != uuid.Nil {
		_ = cm.callRepo.UpdateCallStatus(ctx, callLogID, database.CallStatusCancelled)
	}

	cm.cancelRingingTimer(roomID)

	// Notify all conversation members that the call was cancelled
	cm.broadcastCallCancelled(ctx, roomID, callLogID, callerID)

	// Remove from active calls
	cm.mu.Lock()
	delete(cm.calls, roomID)
	cm.mu.Unlock()

	return nil
}

// GetCallMode returns the mode for an active call, or empty string if none.
func (cm *CallManager) GetCallMode(roomID uuid.UUID) domain.CallMode {
	cm.mu.RLock()
	defer cm.mu.RUnlock()
	if call, ok := cm.calls[roomID]; ok {
		return call.Mode
	}
	return ""
}

// IsUserInCall checks if a user is in any call for the given room.
func (cm *CallManager) IsUserInCall(roomID, userID uuid.UUID) bool {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()
	if !exists {
		return false
	}
	call.mu.RLock()
	defer call.mu.RUnlock()
	_, ok := call.Members[userID]
	return ok
}

// MigrateToSFU transitions a P2P call to SFU mode.
// It notifies existing participants and updates the mode.
func (cm *CallManager) MigrateToSFU(ctx context.Context, roomID uuid.UUID) (*ActiveCall, error) {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()

	if !exists {
		return nil, &CallError{Code: "no_call", Message: "No active call to migrate"}
	}

	call.mu.Lock()
	call.Mode = domain.CallModeSFU
	members := make(map[uuid.UUID]string, len(call.Members))
	for k, v := range call.Members {
		members[k] = v
	}
	call.mu.Unlock()

	// Notify P2P participants about migration
	migrationEvent := map[string]interface{}{
		"room_id": roomID.String(),
		"reason":  "switching_to_group",
	}
	payloadBytes, _ := json.Marshal(migrationEvent)

	for userID := range members {
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(userID.String()),
			Type:    EventTypeCallMigration,
			Payload: payloadBytes,
		}
		if err := cm.pubsub.Publish(ctx, msg.Topic, msg); err != nil {
			cm.logger.Error("failed to publish migration event", "error", err, "user_id", userID)
		}
	}

	return call, nil
}

// GetParticipants returns a copy of the participant list for a call.
func (cm *CallManager) GetParticipants(roomID uuid.UUID) []Participant {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()
	if !exists {
		return nil
	}
	call.mu.RLock()
	defer call.mu.RUnlock()
	participants := make([]Participant, 0, len(call.Members))
	for uid, uname := range call.Members {
		participants = append(participants, Participant{UserID: uid, Username: uname})
	}
	return participants
}

// -------------------------------------------------------------------
// Internal helpers
// -------------------------------------------------------------------

func (c *ActiveCall) getCallLogID() uuid.UUID {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.CallLogID
}

func (cm *CallManager) endCall(ctx context.Context, roomID uuid.UUID, callLogID uuid.UUID) {
	cm.mu.Lock()
	cm.endCallLocked(ctx, roomID)
	cm.mu.Unlock()
}

// endCallLocked removes a call. Caller must hold cm.mu write lock.
func (cm *CallManager) endCallLocked(ctx context.Context, roomID uuid.UUID) {
	call, ok := cm.calls[roomID]
	if !ok {
		return
	}
	callLogID := call.getCallLogID()
	delete(cm.calls, roomID)
	cm.cancelRingingTimer(roomID)

	if cm.callRepo != nil && callLogID != uuid.Nil {
		if err := cm.callRepo.EndCall(ctx, callLogID); err != nil {
			cm.logger.Error("failed to end call in DB", "error", err, "call_id", callLogID)
		}
	}
	cm.logger.Info("call ended", "room_id", roomID, "call_id", callLogID)
}

func (cm *CallManager) startRingingTimer(ctx context.Context, roomID uuid.UUID, callLogID uuid.UUID, initiatorID uuid.UUID) {
	timerCtx, cancel := context.WithCancel(context.Background())

	cm.ringingTimersMu.Lock()
	// Cancel any existing timer for this room
	if oldCancel, ok := cm.ringingTimers[roomID]; ok {
		oldCancel()
	}
	cm.ringingTimers[roomID] = cancel
	cm.ringingTimersMu.Unlock()

	go func() {
		select {
		case <-time.After(RingingTimeout):
			cm.logger.Info("ringing timeout, marking call as missed",
				"room_id", roomID, "call_id", callLogID)

			// Mark as missed in DB
			if cm.callRepo != nil && callLogID != uuid.Nil {
				_ = cm.callRepo.UpdateCallStatus(ctx, callLogID, database.CallStatusMissed)
			}

			// Notify the caller that no one answered
			endPayload := CallEndedPayload{CallID: callLogID, DurationSeconds: 0}
			payloadBytes, _ := json.Marshal(endPayload)
			msg := &pubsub.Message{
				Topic:   pubsub.Topics.User(initiatorID.String()),
				Type:    EventTypeCallEnded,
				Payload: payloadBytes,
			}
			_ = cm.pubsub.Publish(ctx, msg.Topic, msg)

			// Clean up
			cm.mu.Lock()
			delete(cm.calls, roomID)
			cm.mu.Unlock()

		case <-timerCtx.Done():
			// Timer was cancelled (someone answered or call was cancelled)
		}
	}()
}

func (cm *CallManager) cancelRingingTimer(roomID uuid.UUID) {
	cm.ringingTimersMu.Lock()
	defer cm.ringingTimersMu.Unlock()
	if cancel, ok := cm.ringingTimers[roomID]; ok {
		cancel()
		delete(cm.ringingTimers, roomID)
	}
}

func (cm *CallManager) broadcastIncomingCall(
	ctx context.Context,
	conversationID, callID uuid.UUID,
	caller *SignalingContext,
	callType string,
) {
	if cm.convRepo == nil {
		return
	}
	conv, err := cm.convRepo.GetByID(ctx, conversationID)
	if err != nil {
		cm.logger.Error("failed to get conversation for call notification", "error", err)
		return
	}

	incomingPayload := CallIncomingPayload{
		CallID:           callID,
		ConversationID:   conversationID,
		CallerID:         caller.UserID,
		CallerName:       caller.Username,
		CallType:         callType,
		IsGroup:          conv.Type == domain.ConversationTypeGroup,
		ConversationName: conv.Title,
	}
	payloadBytes, _ := json.Marshal(incomingPayload)

	for _, member := range conv.Members {
		if member.UserID == caller.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(member.UserID.String()),
			Type:    EventTypeCallIncoming,
			Payload: payloadBytes,
		}
		if err := cm.pubsub.Publish(ctx, msg.Topic, msg); err != nil {
			cm.logger.Error("failed to send incoming call notification",
				"user_id", member.UserID, "error", err)
		}
	}
}

func (cm *CallManager) broadcastCallCancelled(
	ctx context.Context,
	conversationID, callID, callerID uuid.UUID,
) {
	if cm.convRepo == nil {
		return
	}
	conv, err := cm.convRepo.GetByID(ctx, conversationID)
	if err != nil {
		cm.logger.Error("failed to get conversation for cancel notification", "error", err)
		return
	}

	cancelPayload := CallCancelledPayload{
		CallID:   callID,
		CallerID: callerID,
	}
	payloadBytes, _ := json.Marshal(cancelPayload)

	for _, member := range conv.Members {
		if member.UserID == callerID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(member.UserID.String()),
			Type:    EventTypeCallCancelled,
			Payload: payloadBytes,
		}
		_ = cm.pubsub.Publish(ctx, msg.Topic, msg)
	}
}

// RelayMuteUpdate sends mute state changes to other call participants.
func (cm *CallManager) RelayMuteUpdate(ctx context.Context, roomID uuid.UUID, senderID uuid.UUID, kind string, muted bool) error {
	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()
	if !exists {
		return &CallError{Code: "no_call", Message: "No active call in this room"}
	}

	relayPayload := map[string]interface{}{
		"room_id": roomID.String(),
		"user_id": senderID.String(),
		"kind":    kind,
		"muted":   muted,
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	call.mu.RLock()
	defer call.mu.RUnlock()
	for uid := range call.Members {
		if uid == senderID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(uid.String()),
			Type:    EventTypeCallMuteUpdate,
			Payload: payloadBytes,
		}
		_ = cm.pubsub.Publish(ctx, msg.Topic, msg)
	}
	return nil
}

// BroadcastParticipantJoined notifies other call members about a new joiner.
func (cm *CallManager) BroadcastParticipantJoined(ctx context.Context, roomID uuid.UUID, joiner *SignalingContext) {
	event := CallParticipantEvent{
		RoomID:   roomID,
		UserID:   joiner.UserID,
		Username: joiner.Username,
		Action:   "joined",
	}
	payloadBytes, _ := json.Marshal(event)

	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()
	if !exists {
		return
	}
	call.mu.RLock()
	defer call.mu.RUnlock()
	for uid := range call.Members {
		if uid == joiner.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(uid.String()),
			Type:    EventTypeCallParticipantJoined,
			Payload: payloadBytes,
		}
		_ = cm.pubsub.Publish(ctx, msg.Topic, msg)
	}
}

// BroadcastParticipantLeft notifies other call members that someone left.
func (cm *CallManager) BroadcastParticipantLeft(ctx context.Context, roomID uuid.UUID, leaver *SignalingContext) {
	event := CallParticipantEvent{
		RoomID:   roomID,
		UserID:   leaver.UserID,
		Username: leaver.Username,
		Action:   "left",
	}
	payloadBytes, _ := json.Marshal(event)

	cm.mu.RLock()
	call, exists := cm.calls[roomID]
	cm.mu.RUnlock()
	if !exists {
		return
	}
	call.mu.RLock()
	defer call.mu.RUnlock()
	for uid := range call.Members {
		if uid == leaver.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(uid.String()),
			Type:    EventTypeCallParticipantLeft,
			Payload: payloadBytes,
		}
		_ = cm.pubsub.Publish(ctx, msg.Topic, msg)
	}
}
