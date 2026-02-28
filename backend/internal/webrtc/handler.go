package webrtc

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/domain"
	"github.com/observer/teatime/internal/pubsub"
)

// CallHandler processes WebRTC signaling messages for P2P calls.
// It delegates call lifecycle (join/leave/cancel) to CallManager and
// handles pure signal relay (offer/answer/ICE) directly.
type CallHandler struct {
	callMgr  *CallManager
	convRepo *database.ConversationRepository
	callRepo *database.CallRepository
	pubsub   pubsub.PubSub
	logger   *slog.Logger
}

// NewCallHandler creates a new call handler backed by a CallManager.
func NewCallHandler(cm *CallManager, convRepo *database.ConversationRepository, callRepo *database.CallRepository, ps pubsub.PubSub, logger *slog.Logger) *CallHandler {
	return &CallHandler{
		callMgr:  cm,
		convRepo: convRepo,
		callRepo: callRepo,
		pubsub:   ps,
		logger:   logger.With("component", "call_handler"),
	}
}

// SignalingContext provides user context for call handling
type SignalingContext struct {
	UserID   uuid.UUID
	Username string
}

// HandleJoin processes a call.join message — delegates lifecycle to CallManager.
func (h *CallHandler) HandleJoin(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) (*CallConfigPayload, error) {
	var p CallJoinPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return nil, &CallError{Code: "invalid_payload", Message: "Invalid join payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return nil, &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	// Verify user is member of the conversation
	isMember, err := h.convRepo.IsMember(ctx, roomID, sigCtx.UserID)
	if err != nil || !isMember {
		return nil, &CallError{Code: "not_member", Message: "Not a member of this conversation"}
	}

	// Check if a call already exists for this room
	existing := h.callMgr.GetCall(roomID)
	var isInitiator bool

	if existing == nil {
		// First participant — start the call
		_, err := h.callMgr.StartCall(ctx, roomID, sigCtx, domain.CallModeP2P, "video")
		if err != nil {
			return nil, &CallError{Code: "start_failed", Message: err.Error()}
		}
		isInitiator = true
	} else {
		// Subsequent participant — join the existing call
		_, isInit, err := h.callMgr.JoinCall(ctx, roomID, sigCtx)
		if err != nil {
			return nil, &CallError{Code: "join_failed", Message: err.Error()}
		}
		isInitiator = isInit
	}

	// Broadcast participant joined to others
	h.callMgr.BroadcastParticipantJoined(ctx, roomID, sigCtx)

	h.logger.Info("user joined call",
		"room_id", roomID,
		"user_id", sigCtx.UserID,
		"username", sigCtx.Username,
		"is_initiator", isInitiator)

	// Return config with ICE servers and current participants
	config := &CallConfigPayload{
		RoomID:       roomID,
		ICEServers:   h.callMgr.GetConfig().GetICEServers(),
		Participants: h.callMgr.GetParticipants(roomID),
		IsInitiator:  isInitiator,
	}

	return config, nil
}

// HandleLeave processes a call.leave message
func (h *CallHandler) HandleLeave(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p CallLeavePayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid leave payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	h.callMgr.BroadcastParticipantLeft(ctx, roomID, sigCtx)
	h.callMgr.LeaveCall(ctx, roomID, sigCtx.UserID)
	return nil
}

// HandleOffer relays an SDP offer to target participant
func (h *CallHandler) HandleOffer(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p CallOfferPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid offer payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	targetID, err := uuid.Parse(p.TargetID)
	if err != nil {
		return &CallError{Code: "invalid_target", Message: "Invalid target ID"}
	}

	h.logger.Info("relaying offer", "from", sigCtx.UserID, "to", targetID, "room", roomID)

	// Verify both users are in the call
	if !h.callMgr.IsUserInCall(roomID, sigCtx.UserID) {
		return &CallError{Code: "not_in_call", Message: "You are not in this call"}
	}
	if !h.callMgr.IsUserInCall(roomID, targetID) {
		h.logger.Warn("call.offer target not in call", "target_id", targetID, "room_id", roomID)
		return &CallError{Code: "target_not_found", Message: "Target participant not found in call"}
	}

	// Relay the offer to target user via pubsub
	relayPayload := map[string]interface{}{
		"room_id":   roomID.String(),
		"from_id":   sigCtx.UserID.String(),
		"from_name": sigCtx.Username,
		"sdp":       p.SDP,
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(targetID.String()),
		Type:    EventTypeCallOffer,
		Payload: payloadBytes,
	}
	return h.pubsub.Publish(ctx, msg.Topic, msg)
}

// HandleAnswer relays an SDP answer to target participant
func (h *CallHandler) HandleAnswer(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p CallAnswerPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid answer payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	targetID, err := uuid.Parse(p.TargetID)
	if err != nil {
		return &CallError{Code: "invalid_target", Message: "Invalid target ID"}
	}

	h.logger.Info("relaying answer", "from", sigCtx.UserID, "to", targetID, "room", roomID)

	if !h.callMgr.IsUserInCall(roomID, targetID) {
		h.logger.Warn("call.answer target not in call", "target_id", targetID, "room_id", roomID)
		return &CallError{Code: "target_not_found", Message: "Target participant not found in call"}
	}

	relayPayload := map[string]interface{}{
		"room_id":   roomID.String(),
		"from_id":   sigCtx.UserID.String(),
		"from_name": sigCtx.Username,
		"sdp":       p.SDP,
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(targetID.String()),
		Type:    EventTypeCallAnswer,
		Payload: payloadBytes,
	}
	return h.pubsub.Publish(ctx, msg.Topic, msg)
}

// HandleICECandidate relays an ICE candidate to target participant
func (h *CallHandler) HandleICECandidate(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p CallICECandidatePayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid ICE candidate payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	targetID, err := uuid.Parse(p.TargetID)
	if err != nil {
		return &CallError{Code: "invalid_target", Message: "Invalid target ID"}
	}

	if !h.callMgr.IsUserInCall(roomID, targetID) {
		return &CallError{Code: "target_not_found", Message: "Target participant not found in call"}
	}

	relayPayload := map[string]interface{}{
		"room_id":   roomID.String(),
		"from_id":   sigCtx.UserID.String(),
		"candidate": p.Candidate,
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(targetID.String()),
		Type:    EventTypeCallICECandidate,
		Payload: payloadBytes,
	}
	return h.pubsub.Publish(ctx, msg.Topic, msg)
}

// HandleDeclined processes a call.declined message
func (h *CallHandler) HandleDeclined(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p struct {
		CallID         string `json:"call_id"`
		ConversationID string `json:"conversation_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid decline payload"}
	}

	callID, err := uuid.Parse(p.CallID)
	if err != nil {
		return &CallError{Code: "invalid_call_id", Message: "Invalid call ID"}
	}

	// Update call status in database
	if h.callRepo != nil {
		_ = h.callRepo.UpdateCallStatus(ctx, callID, database.CallStatusDeclined)
	}

	// Get call log to find the caller
	if h.callRepo == nil {
		return nil
	}
	call, err := h.callRepo.GetCallLog(ctx, callID)
	if err != nil {
		h.logger.Error("failed to get call log for decline", "error", err, "call_id", callID)
		return &CallError{Code: "call_not_found", Message: "Call not found"}
	}

	relayPayload := map[string]interface{}{
		"call_id":         callID.String(),
		"conversation_id": p.ConversationID,
		"decliner_id":     sigCtx.UserID.String(),
		"decliner_name":   sigCtx.Username,
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(call.InitiatorID.String()),
		Type:    EventTypeCallDeclined,
		Payload: payloadBytes,
	}
	h.logger.Info("relaying call declined", "from", sigCtx.UserID, "to", call.InitiatorID)
	return h.pubsub.Publish(ctx, msg.Topic, msg)
}

// HandleCancelled processes a call.cancelled message (caller hung up before answer)
func (h *CallHandler) HandleCancelled(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p struct {
		RoomID string `json:"room_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid cancel payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	return h.callMgr.CancelCall(ctx, roomID, sigCtx.UserID)
}

// HandleReady processes a call.ready message — relays to other participants
func (h *CallHandler) HandleReady(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p struct {
		RoomID string `json:"room_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid ready payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	if h.callMgr.GetCall(roomID) == nil {
		return &CallError{Code: "no_call", Message: "No active call in this room"}
	}

	h.logger.Info("relaying call.ready", "from", sigCtx.UserID, "room_id", roomID)

	relayPayload := map[string]string{
		"room_id": roomID.String(),
		"from_id": sigCtx.UserID.String(),
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	// Send to each participant directly (not room topic) to avoid echo
	participants := h.callMgr.GetParticipants(roomID)
	for _, p := range participants {
		if p.UserID == sigCtx.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(p.UserID.String()),
			Type:    EventTypeCallReady,
			Payload: payloadBytes,
		}
		_ = h.pubsub.Publish(ctx, msg.Topic, msg)
	}
	return nil
}

// CallError represents an error during call handling
type CallError struct {
	Code    string
	Message string
}

func (e *CallError) Error() string {
	return e.Message
}

// HandleMuteUpdate processes a call.mute_update message for P2P calls
func (h *CallHandler) HandleMuteUpdate(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p struct {
		RoomID string `json:"room_id"`
		Kind   string `json:"kind"`
		Muted  bool   `json:"muted"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid mute update payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	return h.callMgr.RelayMuteUpdate(ctx, roomID, sigCtx.UserID, p.Kind, p.Muted)
}

// IsUserInRoom checks if a user is in a call for the given room
func (h *CallHandler) IsUserInRoom(roomID, userID uuid.UUID) bool {
	return h.callMgr.IsUserInCall(roomID, userID)
}

// HandleDisconnect cleans up user from all active calls
func (h *CallHandler) HandleDisconnect(ctx context.Context, userID uuid.UUID, username string) {
	if h.callMgr == nil {
		return
	}
	h.callMgr.HandleDisconnect(ctx, userID)
}
