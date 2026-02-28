// Package webrtc provides WebRTC functionality for video/audio calls.
// This file handles signaling messages for SFU-based group calls.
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

// Additional event types for SFU are defined in protocol.go

// SFUHandler processes signaling messages for group calls
type SFUHandler struct {
	sfu      *SFU
	callMgr  *CallManager // Unified call lifecycle manager
	convRepo *database.ConversationRepository
	callRepo *database.CallRepository
	pubsub   pubsub.PubSub
	logger   *slog.Logger
}

// NewSFUHandler creates a new SFU handler
func NewSFUHandler(
	sfu *SFU,
	callMgr *CallManager,
	convRepo *database.ConversationRepository,
	callRepo *database.CallRepository,
	ps pubsub.PubSub,
	logger *slog.Logger,
) *SFUHandler {
	return &SFUHandler{
		sfu:      sfu,
		callMgr:  callMgr,
		convRepo: convRepo,
		callRepo: callRepo,
		pubsub:   ps,
		logger:   logger.With("component", "sfu_handler"),
	}
}

// SFUJoinPayload is the payload for joining a group call
type SFUJoinPayload struct {
	RoomID   string `json:"room_id"`
	IsGroup  bool   `json:"is_group"`  // True for group calls (use SFU), false for P2P
	CallType string `json:"call_type"` // "video" or "audio"
}

// SFUOfferPayload contains SDP offer/answer for SFU
type SFUOfferPayload struct {
	RoomID string `json:"room_id"`
	SDP    string `json:"sdp"`
}

// SFUCandidatePayload contains ICE candidate for SFU
type SFUCandidatePayload struct {
	RoomID    string      `json:"room_id"`
	Candidate interface{} `json:"candidate"`
}

// SFUConfigPayload is sent to client after joining a group call
type SFUConfigPayload struct {
	RoomID       uuid.UUID     `json:"room_id"`
	ICEServers   []ICEServer   `json:"ice_servers"`
	Participants []Participant `json:"participants"`
	Mode         string        `json:"mode"` // "sfu" or "p2p"
	SDP          string        `json:"sdp,omitempty"`
	IsInitiator  bool          `json:"is_initiator"`
}

// SFUTracksPayload contains track information
type SFUTracksPayload struct {
	RoomID string      `json:"room_id"`
	Tracks []TrackInfo `json:"tracks"`
}

// HandleGroupJoin processes a group call join request
// This determines whether to use SFU or P2P based on the conversation type and participant count
func (h *SFUHandler) HandleGroupJoin(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) (*SFUConfigPayload, error) {
	var p SFUJoinPayload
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

	// Get conversation to check if it's a group
	conv, err := h.convRepo.GetByID(ctx, roomID)
	if err != nil {
		return nil, &CallError{Code: "not_found", Message: "Conversation not found"}
	}

	// For group conversations (3+ members) or explicit group flag, use SFU
	isGroup := p.IsGroup || conv.Type == domain.ConversationTypeGroup || len(conv.Members) > 2

	if isGroup {
		// FIX 1: Split-Brain Detection & Migration
		// Check if there is an active P2P call for this room
		existingCall := h.callMgr.GetCall(roomID)
		if existingCall != nil && existingCall.Mode == domain.CallModeP2P {
			h.logger.Info("detected P2P call during group join - triggering migration", "room_id", roomID)

			// MigrateToSFU notifies existing P2P participants and switches mode
			_, err := h.callMgr.MigrateToSFU(ctx, roomID)
			if err != nil {
				h.logger.Error("failed to migrate P2P call to SFU", "error", err)
			}
		}

		return h.joinSFU(ctx, sigCtx, roomID, p.CallType)
	}

	// For 1:1 calls, use P2P (existing logic)
	return h.joinP2P(ctx, sigCtx, roomID, p.CallType)
}

// joinSFU handles joining via the SFU
func (h *SFUHandler) joinSFU(ctx context.Context, sigCtx *SignalingContext, roomID uuid.UUID, callType string) (*SFUConfigPayload, error) {
	h.logger.Info("user joining SFU room",
		"room_id", roomID,
		"user_id", sigCtx.UserID,
		"username", sigCtx.Username)

	// Delegate call lifecycle to CallManager
	existing := h.callMgr.GetCall(roomID)
	var isInitiator bool
	if existing == nil {
		_, err := h.callMgr.StartCall(ctx, roomID, sigCtx, domain.CallModeSFU, callType)
		if err != nil {
			return nil, &CallError{Code: "start_failed", Message: err.Error()}
		}
		isInitiator = true
	} else {
		_, isInit, err := h.callMgr.JoinCall(ctx, roomID, sigCtx)
		if err != nil {
			return nil, &CallError{Code: "join_failed", Message: err.Error()}
		}
		isInitiator = isInit
	}

	// Join SFU-level room (creates Pion peer connection)
	participant, err := h.sfu.JoinRoom(ctx, roomID, sigCtx.UserID, sigCtx.Username)
	if err != nil {
		return nil, &CallError{Code: "join_failed", Message: err.Error()}
	}

	room := h.sfu.GetRoom(roomID)
	if room == nil {
		return nil, &CallError{Code: "room_not_found", Message: "Room not found after join"}
	}

	// Notify other participants about new joiner
	h.broadcastParticipantJoined(ctx, room, sigCtx)

	// Create initial offer to send to the participant
	var offerSDP string
	offer, err := participant.CreateOffer(ctx)
	if err != nil {
		h.logger.Error("failed to create initial offer", "error", err)
	} else {
		offerSDP = offer

		// Flush pending ICE candidates that were buffered during CreateOffer
		participant.mu.Lock()
		candidates := participant.pendingCandidates
		participant.pendingCandidates = nil
		participant.mu.Unlock()

		for _, c := range candidates {
			participant.emitCandidate(ctx, c)
		}
	}

	// Send track info so frontend can identify remote streams
	h.sendTrackInfo(ctx, sigCtx.UserID, room)

	// Return SFU config
	iceServers := h.callMgr.GetConfig().GetICEServers()
	return &SFUConfigPayload{
		RoomID:       roomID,
		ICEServers:   iceServers,
		Participants: room.GetParticipantList(),
		Mode:         "sfu",
		SDP:          offerSDP,
		IsInitiator:  isInitiator, // Set based on whether they created the call
	}, nil
}

// joinP2P handles joining via P2P (delegates lifecycle to CallManager)
func (h *SFUHandler) joinP2P(ctx context.Context, sigCtx *SignalingContext, roomID uuid.UUID, callType string) (*SFUConfigPayload, error) {
	h.logger.Info("user joining P2P call via SFUHandler",
		"room_id", roomID,
		"user_id", sigCtx.UserID,
		"username", sigCtx.Username)

	// Delegate call lifecycle to CallManager
	existing := h.callMgr.GetCall(roomID)
	var isInitiator bool
	if existing == nil {
		_, err := h.callMgr.StartCall(ctx, roomID, sigCtx, domain.CallModeP2P, callType)
		if err != nil {
			return nil, &CallError{Code: "start_failed", Message: err.Error()}
		}
		isInitiator = true
	} else {
		_, isInit, err := h.callMgr.JoinCall(ctx, roomID, sigCtx)
		if err != nil {
			return nil, &CallError{Code: "join_failed", Message: err.Error()}
		}
		isInitiator = isInit
	}

	h.callMgr.BroadcastParticipantJoined(ctx, roomID, sigCtx)

	iceServers := h.callMgr.GetConfig().GetICEServers()
	return &SFUConfigPayload{
		RoomID:       roomID,
		ICEServers:   iceServers,
		Participants: h.callMgr.GetParticipants(roomID),
		Mode:         "p2p",
		IsInitiator:  isInitiator,
	}, nil
}

// HandleSFUOffer handles an SDP offer from the client to the SFU
func (h *SFUHandler) HandleSFUOffer(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p SFUOfferPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid offer payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	room := h.sfu.GetRoom(roomID)
	if room == nil {
		return &CallError{Code: "room_not_found", Message: "Room not found"}
	}

	participant := room.GetParticipant(sigCtx.UserID)
	if participant == nil {
		return &CallError{Code: "not_in_call", Message: "Not in this call"}
	}

	// Handle the offer and get answer
	answer, err := participant.HandleOffer(ctx, p.SDP)
	if err != nil {
		return &CallError{Code: "offer_failed", Message: err.Error()}
	}

	// Send answer back to participant
	h.sendAnswerToParticipant(ctx, sigCtx.UserID, roomID, answer)

	return nil
}

// HandleSFUAnswer handles an SDP answer from the client to the SFU
func (h *SFUHandler) HandleSFUAnswer(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p SFUOfferPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid answer payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	room := h.sfu.GetRoom(roomID)
	if room == nil {
		return &CallError{Code: "room_not_found", Message: "Room not found"}
	}

	participant := room.GetParticipant(sigCtx.UserID)
	if participant == nil {
		return &CallError{Code: "not_in_call", Message: "Not in this call"}
	}

	if err := participant.HandleAnswer(ctx, p.SDP); err != nil {
		return &CallError{Code: "answer_failed", Message: err.Error()}
	}

	return nil
}

// HandleSFUCandidate handles an ICE candidate from the client
func (h *SFUHandler) HandleSFUCandidate(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p SFUCandidatePayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid candidate payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	room := h.sfu.GetRoom(roomID)
	if room == nil {
		return &CallError{Code: "room_not_found", Message: "Room not found"}
	}

	participant := room.GetParticipant(sigCtx.UserID)
	if participant == nil {
		return &CallError{Code: "not_in_call", Message: "Not in this call"}
	}

	if err := participant.HandleICECandidate(ctx, p.Candidate); err != nil {
		return &CallError{Code: "candidate_failed", Message: err.Error()}
	}

	return nil
}

// HandleSFULeave handles a participant leaving the SFU room
func (h *SFUHandler) HandleSFULeave(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
	var p CallLeavePayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return &CallError{Code: "invalid_payload", Message: "Invalid leave payload"}
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return &CallError{Code: "invalid_room", Message: "Invalid room ID"}
	}

	// Remove from SFU room
	room := h.sfu.GetRoom(roomID)
	if room != nil {
		room.RemoveParticipant(sigCtx.UserID)

		// Notify others in SFU
		h.broadcastParticipantLeft(ctx, room, sigCtx)

		if room.ParticipantCount() == 0 {
			h.sfu.DeleteRoom(roomID)
		}
	}

	// Remove from CallManager (handles DB cleanup when empty)
	h.callMgr.LeaveCall(ctx, roomID, sigCtx.UserID)

	h.logger.Info("user left SFU room", "room_id", roomID, "user_id", sigCtx.UserID)
	return nil
}

func (h *SFUHandler) sendAnswerToParticipant(ctx context.Context, userID, roomID uuid.UUID, sdp string) {
	payload := map[string]interface{}{
		"room_id": roomID.String(),
		"sdp":     sdp,
	}
	payloadBytes, _ := json.Marshal(payload)

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(userID.String()),
		Type:    EventTypeSFUAnswer,
		Payload: payloadBytes,
	}
	_ = h.pubsub.Publish(ctx, msg.Topic, msg)
}

func (h *SFUHandler) broadcastParticipantJoined(ctx context.Context, room *SFURoom, joiner *SignalingContext) {
	event := CallParticipantEvent{
		RoomID:   room.ID,
		UserID:   joiner.UserID,
		Username: joiner.Username,
		Action:   "joined",
	}
	payloadBytes, _ := json.Marshal(event)

	room.mu.RLock()
	defer room.mu.RUnlock()

	for _, p := range room.participants {
		if p.UserID == joiner.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(p.UserID.String()),
			Type:    EventTypeCallParticipantJoined,
			Payload: payloadBytes,
		}
		_ = h.pubsub.Publish(ctx, msg.Topic, msg)
	}
}

func (h *SFUHandler) sendTrackInfo(ctx context.Context, userID uuid.UUID, room *SFURoom) {
	// Get all tracks from all participants
	tracks := room.GetTracks()

	payload := SFUTracksPayload{
		RoomID: room.ID.String(),
		Tracks: tracks,
	}

	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		h.logger.Error("failed to marshal track info", "error", err)
		return
	}

	// Send to the specific user
	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(userID.String()),
		Type:    EventTypeSFUTracks,
		Payload: payloadBytes,
	}
	_ = h.pubsub.Publish(ctx, msg.Topic, msg)
}

func (h *SFUHandler) broadcastParticipantLeft(ctx context.Context, room *SFURoom, leaver *SignalingContext) {
	event := CallParticipantEvent{
		RoomID:   room.ID,
		UserID:   leaver.UserID,
		Username: leaver.Username,
		Action:   "left",
	}
	payloadBytes, _ := json.Marshal(event)

	room.mu.RLock()
	defer room.mu.RUnlock()

	for _, p := range room.participants {
		if p.UserID == leaver.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(p.UserID.String()),
			Type:    EventTypeCallParticipantLeft,
			Payload: payloadBytes,
		}
		_ = h.pubsub.Publish(ctx, msg.Topic, msg)
	}
}

// HandleSFUMuteUpdate processes a call.mute_update message for SFU group calls
func (h *SFUHandler) HandleSFUMuteUpdate(ctx context.Context, sigCtx *SignalingContext, payload json.RawMessage) error {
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

	room := h.sfu.GetRoom(roomID)
	if room == nil {
		return &CallError{Code: "room_not_found", Message: "Room not found"}
	}

	// Relay mute update to other participants in the SFU room
	relayPayload := map[string]interface{}{
		"room_id": roomID.String(),
		"user_id": sigCtx.UserID.String(),
		"kind":    p.Kind,
		"muted":   p.Muted,
	}
	payloadBytes, _ := json.Marshal(relayPayload)

	room.mu.RLock()
	defer room.mu.RUnlock()

	for _, participant := range room.participants {
		if participant.UserID == sigCtx.UserID {
			continue
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(participant.UserID.String()),
			Type:    EventTypeCallMuteUpdate,
			Payload: payloadBytes,
		}
		_ = h.pubsub.Publish(ctx, msg.Topic, msg)
	}

	return nil
}

// IsUserInSFURoom checks if a user is in an SFU room
func (h *SFUHandler) IsUserInSFURoom(roomID, userID uuid.UUID) bool {
	room := h.sfu.GetRoom(roomID)
	if room == nil {
		return false
	}
	return room.GetParticipant(userID) != nil
}
