package websocket

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/auth"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/domain"
	"github.com/observer/teatime/internal/pubsub"
	"github.com/observer/teatime/internal/webrtc"
)

// Hub maintains the set of active clients and broadcasts messages
type Hub struct {
	// Registered clients by user ID (one user can have multiple connections)
	clients map[uuid.UUID]map[*Client]bool

	// Room subscriptions: conversation_id -> set of clients
	rooms map[uuid.UUID]map[*Client]bool

	// Channel for registering clients
	register chan *Client

	// Channel for unregistering clients
	unregister chan *Client

	// Mutex for thread-safe access
	mu sync.RWMutex

	// Dependencies
	authService    *auth.Service
	convRepo       *database.ConversationRepository
	userRepo       *database.UserRepository
	attachmentRepo *database.AttachmentRepository
	pubsub         pubsub.PubSub
	callHandler    *webrtc.CallHandler
	sfuHandler     *webrtc.SFUHandler
	logger         *slog.Logger

	// PubSub subscriptions for room-level events
	roomSubs map[uuid.UUID]pubsub.Subscription

	// Call cleanup deferred after a user's last socket closed (guarded by mu).
	// A reconnect within callDisconnectGrace cancels it.
	pendingCallCleanup  map[uuid.UUID]*pendingCallCleanup
	callDisconnectGrace time.Duration
}

// DefaultCallDisconnectGrace is how long a user's call participation survives the loss of
// their last websocket. Clients reconnect their socket on every access-token refresh, and
// flaky networks drop sockets too; neither should eject someone from a call in progress.
const DefaultCallDisconnectGrace = 25 * time.Second

// pendingCallCleanup is a scheduled removal of a user from all call rooms.
type pendingCallCleanup struct {
	timer *time.Timer
	// rooms are the conversation rooms the dropped socket was subscribed to; they are restored
	// on the replacement socket so it keeps receiving room-level call events (call.ready).
	rooms []uuid.UUID
}

// NewHub creates a new Hub
func NewHub(authService *auth.Service, convRepo *database.ConversationRepository, userRepo *database.UserRepository, attachmentRepo *database.AttachmentRepository, ps pubsub.PubSub, logger *slog.Logger) *Hub {
	return &Hub{
		clients:        make(map[uuid.UUID]map[*Client]bool),
		rooms:          make(map[uuid.UUID]map[*Client]bool),
		register:       make(chan *Client),
		unregister:     make(chan *Client),
		authService:    authService,
		convRepo:       convRepo,
		userRepo:       userRepo,
		attachmentRepo: attachmentRepo,
		pubsub:         ps,
		roomSubs:       make(map[uuid.UUID]pubsub.Subscription),
		logger:         logger,

		pendingCallCleanup:  make(map[uuid.UUID]*pendingCallCleanup),
		callDisconnectGrace: DefaultCallDisconnectGrace,
	}
}

// SetCallDisconnectGrace overrides the reconnect grace period. Zero removes users from calls immediately.
func (h *Hub) SetCallDisconnectGrace(d time.Duration) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.callDisconnectGrace = d
}

// SetCallHandler sets the WebRTC call handler for processing call events
func (h *Hub) SetCallHandler(ch *webrtc.CallHandler) {
	h.callHandler = ch
}

// SetSFUHandler sets the SFU handler for group calls
func (h *Hub) SetSFUHandler(sh *webrtc.SFUHandler) {
	h.sfuHandler = sh
}

// Run starts the hub's main loop
func (h *Hub) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case client := <-h.register:
			h.handleRegister(client)
		case client := <-h.unregister:
			h.handleUnregister(client)
		}
	}
}

// Register adds a client to the hub
func (h *Hub) Register(client *Client) {
	h.register <- client
}

// Unregister removes a client from the hub
func (h *Hub) Unregister(client *Client) {
	h.unregister <- client
}

func (h *Hub) handleRegister(client *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()

	// Client not authenticated yet, just track it
	h.logger.Debug("client connected", "remote_addr", client.conn.RemoteAddr())
}

func (h *Hub) handleUnregister(client *Client) {
	// Cleanup user subscription
	client.mu.Lock()
	if client.userSub != nil {
		_ = client.userSub.Unsubscribe()
		client.userSub = nil
	}
	client.mu.Unlock()

	h.mu.Lock()

	userID := client.UserID()
	username := client.Username()
	lastClientGone := false
	if userID != uuid.Nil {
		// Remove from user's client set
		if clients, ok := h.clients[userID]; ok {
			// Unregister client
			if _, ok := clients[client]; ok { // Check if client actually exists in the map
				delete(clients, client)
				if len(clients) == 0 {
					delete(h.clients, userID)
					// User is now offline - could broadcast presence here
					lastClientGone = true
				}
			}
		}
	}

	// Track rooms for call cleanup
	roomsForCallCleanup := make([]uuid.UUID, 0, len(client.rooms))
	for roomID := range client.rooms {
		roomsForCallCleanup = append(roomsForCallCleanup, roomID)
	}

	// Remove from all rooms and track which rooms need unsubscribe
	roomsToCheck := make([]uuid.UUID, 0, len(client.rooms))
	for roomID := range client.rooms {
		if room, ok := h.rooms[roomID]; ok {
			delete(room, client)
			if len(room) == 0 {
				delete(h.rooms, roomID)
				roomsToCheck = append(roomsToCheck, roomID)
			}
		}
	}

	// Ghost participant fix: call.join does not require room.join, so a client can be in a call
	// without ever being in client.rooms. When the user's last socket goes away, schedule their
	// removal from every call room (SFU and P2P) after a short reconnect grace period. While the
	// user still has another socket open they remain in the call, which that socket serves.
	var cleanupNow bool
	if userID != uuid.Nil && lastClientGone {
		cleanupNow = h.scheduleCallCleanupLocked(userID, username, roomsForCallCleanup)
	}

	h.mu.Unlock()

	if cleanupNow {
		h.runCallCleanup(userID, username)
	}

	// Unsubscribe from empty rooms (outside lock)
	for _, roomID := range roomsToCheck {
		h.unsubscribeFromRoom(roomID)
	}

	close(client.send)
	h.logger.Debug("client disconnected", "user_id", userID)
}

// scheduleCallCleanupLocked arms the deferred call cleanup for a user whose last socket closed.
// It returns true when the grace period is disabled and the caller must clean up right away.
// h.mu must be held.
func (h *Hub) scheduleCallCleanupLocked(userID uuid.UUID, username string, rooms []uuid.UUID) bool {
	if h.sfuHandler == nil && h.callHandler == nil {
		return false
	}
	if h.callDisconnectGrace <= 0 {
		return true
	}
	if prev, ok := h.pendingCallCleanup[userID]; ok {
		prev.timer.Stop()
	}

	entry := &pendingCallCleanup{rooms: rooms}
	entry.timer = time.AfterFunc(h.callDisconnectGrace, func() {
		h.mu.Lock()
		// Only act if this exact cleanup is still pending and the user has not come back.
		if h.pendingCallCleanup[userID] != entry || len(h.clients[userID]) > 0 {
			h.mu.Unlock()
			return
		}
		delete(h.pendingCallCleanup, userID)
		h.mu.Unlock()

		h.runCallCleanup(userID, username)
	})
	h.pendingCallCleanup[userID] = entry
	return false
}

// runCallCleanup removes a user from every SFU and P2P call room through the normal leave
// paths: participants are notified, left_at is recorded and the DB call ends once a room empties.
func (h *Hub) runCallCleanup(userID uuid.UUID, username string) {
	ctx := context.Background()
	if h.sfuHandler != nil {
		h.sfuHandler.HandleDisconnect(ctx, userID, username)
	}
	if h.callHandler != nil {
		h.callHandler.HandleDisconnect(ctx, userID, username)
	}
	h.logger.Debug("call cleanup finished for disconnected user", "user_id", userID)
}

// cancelCallCleanupLocked cancels a pending deferred cleanup after the user reconnected and
// returns the rooms the previous socket was in. h.mu must be held.
func (h *Hub) cancelCallCleanupLocked(userID uuid.UUID) []uuid.UUID {
	entry, ok := h.pendingCallCleanup[userID]
	if !ok {
		return nil
	}
	entry.timer.Stop()
	delete(h.pendingCallCleanup, userID)
	return entry.rooms
}

// registerUserClient records an authenticated client under its user. If the user was in the
// grace period after losing their last socket, the pending call cleanup is cancelled and the
// room subscriptions of the old socket are restored on this one, so it keeps receiving that
// room's call events (call.ready is delivered per conversation room, not per user).
func (h *Hub) registerUserClient(client *Client, userID uuid.UUID) {
	h.mu.Lock()
	if h.clients[userID] == nil {
		h.clients[userID] = make(map[*Client]bool)
	}
	h.clients[userID][client] = true
	restore := h.cancelCallCleanupLocked(userID)
	h.mu.Unlock()

	for _, roomID := range restore {
		client.JoinRoom(roomID)
		h.mu.Lock()
		if h.rooms[roomID] == nil {
			h.rooms[roomID] = make(map[*Client]bool)
		}
		h.rooms[roomID][client] = true
		h.mu.Unlock()
		h.subscribeToRoom(roomID)
	}
	if len(restore) > 0 {
		h.logger.Info("reconnected within grace period, call cleanup cancelled", "user_id", userID, "restored_rooms", len(restore))
	}
}

// HandleMessage processes incoming WebSocket messages
func (h *Hub) HandleMessage(client *Client, msg *Message) {
	switch msg.Type {
	case EventTypeAuth:
		h.handleAuth(client, msg.Payload)
	case EventTypeRoomJoin:
		h.handleRoomJoin(client, msg.Payload)
	case EventTypeRoomLeave:
		h.handleRoomLeave(client, msg.Payload)
	case EventTypeMessageSend:
		h.handleMessageSend(client, msg.Payload)
	case EventTypeTypingStart:
		h.handleTyping(client, msg.Payload, true)
	case EventTypeTypingStop:
		h.handleTyping(client, msg.Payload, false)
	case EventTypeReceiptRead:
		h.handleReceiptRead(client, msg.Payload)
	// WebRTC call events
	case webrtc.EventTypeCallJoin:
		h.handleCallJoin(client, msg.Payload)
	case webrtc.EventTypeCallLeave:
		h.handleCallLeave(client, msg.Payload)
	case webrtc.EventTypeCallOffer:
		h.handleCallOffer(client, msg.Payload)
	case webrtc.EventTypeCallAnswer:
		h.handleCallAnswer(client, msg.Payload)
	case webrtc.EventTypeCallICECandidate:
		h.handleCallICECandidate(client, msg.Payload)
	case webrtc.EventTypeCallDeclined:
		h.handleCallDeclined(client, msg.Payload)
	case webrtc.EventTypeCallReady:
		h.handleCallReady(client, msg.Payload)
	case webrtc.EventTypeCallMuteUpdate:
		h.handleCallMuteUpdate(client, msg.Payload)
	// SFU group call events
	case webrtc.EventTypeSFUJoin:
		h.handleSFUJoin(client, msg.Payload)
	case webrtc.EventTypeSFUOffer:
		h.handleSFUOffer(client, msg.Payload)
	case webrtc.EventTypeSFUAnswer:
		h.handleSFUAnswer(client, msg.Payload)
	case webrtc.EventTypeSFUCandidate:
		h.handleSFUCandidate(client, msg.Payload)
	case webrtc.EventTypeSFULeave:
		h.handleSFULeave(client, msg.Payload)
	case webrtc.EventTypeCallDiag:
		h.handleCallDiag(client, msg.Payload)
	default:
		client.sendError("unknown_event", "Unknown event type: "+msg.Type)
	}
}

func (h *Hub) handleAuth(client *Client, payload json.RawMessage) {
	var p AuthPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		client.sendError("invalid_payload", "Invalid auth payload")
		return
	}

	// Validate token
	authCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	claims, err := h.authService.AuthenticateToken(authCtx, p.Token)
	cancel()
	if err != nil {
		if errors.Is(err, auth.ErrUserLookup) {
			// Transient store failure: the client retries via its refresh flow.
			h.logger.Error("auth user lookup failed", "error", err)
		}
		client.sendError("auth_failed", "Invalid or expired token")
		return
	}

	// Set user info on client
	client.SetUser(claims.UserID, claims.Username)

	// Register client to user's connection set (cancels a pending call cleanup on reconnect)
	h.registerUserClient(client, claims.UserID)

	// Send success
	msg, _ := NewMessage(EventTypeAuthSuccess, AuthSuccessPayload{
		UserID:   claims.UserID,
		Username: claims.Username,
	})
	_ = client.Send(msg)

	h.logger.Info("client authenticated", "user_id", claims.UserID, "username", claims.Username)

	// Subscribe user to their personal event channel
	h.subscribeUserToEvents(client, claims.UserID)
}

func (h *Hub) handleRoomJoin(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	var p RoomJoinPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		client.sendError("invalid_payload", "Invalid room join payload")
		return
	}

	convID, err := uuid.Parse(p.ConversationID)
	if err != nil {
		client.sendError("invalid_conversation", "Invalid conversation ID")
		return
	}

	// Check if user is a member
	ctx := context.Background()
	userID := client.UserID()
	isMember, err := h.convRepo.IsMember(ctx, convID, userID)
	if err != nil || !isMember {
		client.sendError("not_member", "Not a member of this conversation")
		return
	}

	// Add to room
	client.JoinRoom(convID)

	h.mu.Lock()
	if h.rooms[convID] == nil {
		h.rooms[convID] = make(map[*Client]bool)
	}
	h.rooms[convID][client] = true
	h.mu.Unlock()

	// Ensure we're subscribed to room events via PubSub
	h.subscribeToRoom(convID)

	// Mark all undelivered messages in this conversation as delivered
	deliveredMsgIDs, err := h.convRepo.MarkConversationMessagesDelivered(ctx, convID, userID)
	if err != nil {
		h.logger.Error("failed to mark messages as delivered", "error", err)
	} else if len(deliveredMsgIDs) > 0 {
		// Broadcast batch receipt update to the room
		broadcastPayload := ReceiptBatchUpdatePayload{
			ConversationID: convID,
			MessageIDs:     deliveredMsgIDs,
			UserID:         userID,
			Status:         "delivered",
			Timestamp:      time.Now(),
		}
		h.BroadcastToRoom(convID, EventTypeReceiptUpdate, broadcastPayload)
	}

	h.logger.Debug("client joined room", "user_id", userID, "room_id", convID)
}

func (h *Hub) handleRoomLeave(client *Client, payload json.RawMessage) {
	var p RoomLeavePayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return
	}

	convID, err := uuid.Parse(p.ConversationID)
	if err != nil {
		return
	}

	client.LeaveRoom(convID)

	h.mu.Lock()
	if room, ok := h.rooms[convID]; ok {
		delete(room, client)
		if len(room) == 0 {
			delete(h.rooms, convID)
		}
	}
	h.mu.Unlock()
}

func (h *Hub) handleMessageSend(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	var p MessageSendPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		client.sendError("invalid_payload", "Invalid message payload")
		return
	}

	convID, err := uuid.Parse(p.ConversationID)
	if err != nil {
		client.sendError("invalid_conversation", "Invalid conversation ID")
		return
	}

	if p.BodyText == "" && p.AttachmentID == "" {
		client.sendError("empty_message", "Message cannot be empty")
		return
	}

	if len(p.BodyText) > 10000 {
		client.sendError("message_too_long", "Message exceeds 10000 characters")
		return
	}

	// Check membership
	ctx := context.Background()
	isMember, err := h.convRepo.IsMember(ctx, convID, client.UserID())
	if err != nil || !isMember {
		client.sendError("not_member", "Not a member of this conversation")
		return
	}

	// Create message
	userID := client.UserID()
	msg := &domain.Message{
		ID:             uuid.New(),
		ConversationID: convID,
		SenderID:       &userID,
		BodyText:       p.BodyText,
		CreatedAt:      time.Now(),
	}

	// Add attachment if provided. The sender must own it, it must belong to this
	// conversation, and its upload must have completed.
	var attachment *domain.Attachment
	if p.AttachmentID != "" {
		attachmentUUID, err := uuid.Parse(p.AttachmentID)
		if err != nil {
			client.sendError("invalid_attachment", "Invalid attachment ID")
			return
		}
		attachment, err = h.attachmentRepo.GetAttachmentByID(ctx, attachmentUUID.String())
		if err != nil || attachment.ValidateForMessage(userID, convID) != nil {
			client.sendError("invalid_attachment", "Attachment is not available for this conversation")
			return
		}
		msg.AttachmentID = &attachmentUUID
	}

	// Save to database
	if err := h.convRepo.CreateMessage(ctx, msg); err != nil {
		if errors.Is(err, domain.ErrE2EERequired) {
			client.sendError("e2ee_required", "Direct messages must be end-to-end encrypted")
			return
		}
		h.logger.Error("failed to save message", "error", err)
		client.sendError("save_failed", "Failed to save message")
		return
	}

	var attachmentPayload *AttachmentPayload
	if attachment != nil {
		attachmentID, _ := uuid.Parse(attachment.ID)
		attachmentPayload = &AttachmentPayload{
			ID:        attachmentID,
			Filename:  attachment.Filename,
			MimeType:  attachment.MimeType,
			SizeBytes: attachment.SizeBytes,
		}
	}

	// Broadcast to room
	broadcastPayload := MessageNewPayload{
		ID:             msg.ID,
		ConversationID: convID,
		SenderID:       userID,
		SenderUsername: client.Username(),
		BodyText:       msg.BodyText,
		AttachmentID:   msg.AttachmentID,
		Attachment:     attachmentPayload,
		CreatedAt:      msg.CreatedAt,
		TempID:         p.TempID,
	}

	h.BroadcastToRoom(convID, EventTypeMessageNew, broadcastPayload)
}

func (h *Hub) handleTyping(client *Client, payload json.RawMessage, isTyping bool) {
	if !client.IsAuthenticated() {
		return
	}

	var p TypingPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return
	}

	convID, err := uuid.Parse(p.ConversationID)
	if err != nil {
		return
	}

	// Broadcast typing indicator to other room members
	broadcastPayload := TypingBroadcastPayload{
		ConversationID: convID,
		UserID:         client.UserID(),
		Username:       client.Username(),
		IsTyping:       isTyping,
	}

	h.BroadcastToRoomExcept(convID, client, EventTypeTyping, broadcastPayload)
}

func (h *Hub) handleReceiptRead(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		return
	}

	var p ReceiptReadPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		h.logger.Error("failed to parse receipt read payload", "error", err)
		return
	}

	messageID, err := uuid.Parse(p.MessageID)
	if err != nil {
		h.logger.Error("invalid message_id in receipt read", "error", err)
		return
	}

	ctx := context.Background()
	userID := client.UserID()

	// Get the message to find its conversation
	msg, err := h.convRepo.GetMessageByID(ctx, messageID)
	if err != nil {
		h.logger.Error("failed to get message for receipt", "error", err)
		return
	}

	// Don't mark own messages as read
	if msg.SenderID != nil && *msg.SenderID == userID {
		return
	}

	// Check if user is a member of the conversation
	isMember, err := h.convRepo.IsMember(ctx, msg.ConversationID, userID)
	if err != nil || !isMember {
		return
	}

	// Mark the message as read
	if err := h.convRepo.MarkMessageRead(ctx, messageID, userID); err != nil {
		h.logger.Error("failed to mark message as read", "error", err)
		return
	}

	// Broadcast receipt update to the room
	broadcastPayload := ReceiptUpdatePayload{
		MessageID:      messageID,
		ConversationID: msg.ConversationID,
		UserID:         userID,
		Status:         "read",
		Timestamp:      time.Now(),
	}

	h.BroadcastToRoom(msg.ConversationID, EventTypeReceiptUpdate, broadcastPayload)
}

// ============================================================================
// WebRTC Call Handlers
// ============================================================================

func (h *Hub) handleCallJoin(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	// Record this socket as the call's endpoint before joining, so signaling published
	// during the join already reaches only this socket.
	joinedRoom, marked := h.markCallJoined(client, payload)
	failed := func() {
		if marked {
			client.ClearInCall(joinedRoom)
		}
	}

	// Route through SFU handler if available — it auto-delegates to P2P for 1:1 calls
	if h.sfuHandler != nil {
		config, err := h.sfuHandler.HandleGroupJoin(context.Background(), sigCtx, payload)
		if err != nil {
			failed()
			if callErr, ok := err.(*webrtc.CallError); ok {
				client.sendError(callErr.Code, callErr.Message)
			} else {
				client.sendError("call_error", err.Error())
			}
			return
		}
		msg, _ := NewMessage(webrtc.EventTypeCallConfig, config)
		_ = client.Send(msg)
		return
	}

	// Fallback: direct P2P only (no SFU handler)
	if h.callHandler == nil {
		client.sendError("calls_disabled", "Video calls are not enabled")
		return
	}

	config, err := h.callHandler.HandleJoin(context.Background(), sigCtx, payload)
	if err != nil {
		failed()
		if callErr, ok := err.(*webrtc.CallError); ok {
			client.sendError(callErr.Code, callErr.Message)
		} else {
			client.sendError("call_error", err.Error())
		}
		return
	}

	msg, _ := NewMessage(webrtc.EventTypeCallConfig, config)
	_ = client.Send(msg)
}

func (h *Hub) handleCallLeave(client *Client, payload json.RawMessage) {
	if roomID, ok := callRoomID(payload); ok {
		client.ClearInCall(roomID)
	}
	if !client.IsAuthenticated() || h.callHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	_ = h.callHandler.HandleLeave(context.Background(), sigCtx, payload)
}

func (h *Hub) handleCallOffer(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	if h.callHandler == nil {
		client.sendError("calls_disabled", "Video calls are not enabled")
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	if err := h.callHandler.HandleOffer(context.Background(), sigCtx, payload); err != nil {
		if callErr, ok := err.(*webrtc.CallError); ok {
			client.sendError(callErr.Code, callErr.Message)
		}
	}
}

func (h *Hub) handleCallAnswer(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	if h.callHandler == nil {
		client.sendError("calls_disabled", "Video calls are not enabled")
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	if err := h.callHandler.HandleAnswer(context.Background(), sigCtx, payload); err != nil {
		if callErr, ok := err.(*webrtc.CallError); ok {
			client.sendError(callErr.Code, callErr.Message)
		}
	}
}

func (h *Hub) handleCallICECandidate(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() || h.callHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	_ = h.callHandler.HandleICECandidate(context.Background(), sigCtx, payload)
}

func (h *Hub) handleCallDeclined(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() || h.callHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	_ = h.callHandler.HandleDeclined(context.Background(), sigCtx, payload)
}

func (h *Hub) handleCallReady(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() || h.callHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	_ = h.callHandler.HandleReady(context.Background(), sigCtx, payload)
}

func (h *Hub) handleCallMuteUpdate(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	// Parse room_id to determine which handler to use
	var p struct {
		RoomID string `json:"room_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return
	}

	roomID, err := uuid.Parse(p.RoomID)
	if err != nil {
		return
	}

	// Try SFU room first, then P2P
	if h.sfuHandler != nil && h.sfuHandler.IsUserInSFURoom(roomID, client.UserID()) {
		_ = h.sfuHandler.HandleSFUMuteUpdate(context.Background(), sigCtx, payload)
	} else if h.callHandler != nil {
		_ = h.callHandler.HandleMuteUpdate(context.Background(), sigCtx, payload)
	}
}

func (h *Hub) handleSFUJoin(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	if h.sfuHandler == nil {
		client.sendError("sfu_disabled", "SFU group calls are not enabled")
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	joinedRoom, marked := h.markCallJoined(client, payload)

	config, err := h.sfuHandler.HandleGroupJoin(context.Background(), sigCtx, payload)
	if err != nil {
		if marked {
			client.ClearInCall(joinedRoom)
		}
		if callErr, ok := err.(*webrtc.CallError); ok {
			client.sendError(callErr.Code, callErr.Message)
		} else {
			client.sendError("join_failed", err.Error())
		}
		return
	}

	// Send config back
	responseBytes, _ := json.Marshal(config)
	msg := &Message{
		Type:    webrtc.EventTypeCallConfig,
		Payload: responseBytes,
	}
	_ = client.Send(msg)
}

func (h *Hub) handleSFUOffer(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() || h.sfuHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	if err := h.sfuHandler.HandleSFUOffer(context.Background(), sigCtx, payload); err != nil {
		if callErr, ok := err.(*webrtc.CallError); ok {
			client.sendError(callErr.Code, callErr.Message)
		}
	}
}

func (h *Hub) handleSFUAnswer(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		client.sendError("not_authenticated", "Must authenticate first")
		return
	}

	if h.sfuHandler == nil {
		client.sendError("sfu_disabled", "SFU group calls are not enabled")
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	if err := h.sfuHandler.HandleSFUAnswer(context.Background(), sigCtx, payload); err != nil {
		if callErr, ok := err.(*webrtc.CallError); ok {
			client.sendError(callErr.Code, callErr.Message)
		}
	}
}

func (h *Hub) handleSFUCandidate(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() || h.sfuHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	_ = h.sfuHandler.HandleSFUCandidate(context.Background(), sigCtx, payload)
}

func (h *Hub) handleSFULeave(client *Client, payload json.RawMessage) {
	if roomID, ok := callRoomID(payload); ok {
		client.ClearInCall(roomID)
	}
	if !client.IsAuthenticated() || h.sfuHandler == nil {
		return
	}

	sigCtx := &webrtc.SignalingContext{
		UserID:   client.UserID(),
		Username: client.Username(),
	}

	_ = h.sfuHandler.HandleSFULeave(context.Background(), sigCtx, payload)
}

// BroadcastToRoom sends a message to all clients in a room via PubSub
func (h *Hub) BroadcastToRoom(roomID uuid.UUID, eventType string, payload interface{}) {
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		h.logger.Error("failed to marshal broadcast payload", "error", err)
		return
	}

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.Room(roomID.String()),
		Type:    eventType,
		Payload: payloadBytes,
	}

	if err := h.pubsub.Publish(context.Background(), msg.Topic, msg); err != nil {
		h.logger.Error("failed to publish to room", "room_id", roomID, "error", err)
	}
}

// BroadcastToRoomExcept sends to all room members except one (for typing indicators etc)
func (h *Hub) BroadcastToRoomExcept(roomID uuid.UUID, except *Client, eventType string, payload interface{}) {
	// For local broadcasts with exceptions, we use direct delivery
	// since PubSub doesn't support exception-based filtering
	h.mu.RLock()
	room, ok := h.rooms[roomID]
	if !ok {
		h.mu.RUnlock()
		return
	}

	clients := make([]*Client, 0, len(room))
	for client := range room {
		if client != except {
			clients = append(clients, client)
		}
	}
	h.mu.RUnlock()

	msg, err := NewMessage(eventType, payload)
	if err != nil {
		return
	}

	for _, client := range clients {
		_ = client.Send(msg)
	}
}

// BroadcastToUser sends to all connections of a specific user
func (h *Hub) BroadcastToUser(userID uuid.UUID, eventType string, payload interface{}) {
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		h.logger.Error("failed to marshal user broadcast payload", "error", err)
		return
	}

	msg := &pubsub.Message{
		Topic:   pubsub.Topics.User(userID.String()),
		Type:    eventType,
		Payload: payloadBytes,
	}

	if err := h.pubsub.Publish(context.Background(), msg.Topic, msg); err != nil {
		h.logger.Error("failed to publish to user", "user_id", userID, "error", err)
	}
}

// subscribeToRoom creates a PubSub subscription for a room if one doesn't exist
func (h *Hub) subscribeToRoom(roomID uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if _, exists := h.roomSubs[roomID]; exists {
		return // Already subscribed
	}

	topic := pubsub.Topics.Room(roomID.String())
	sub, err := h.pubsub.Subscribe(context.Background(), topic, func(ctx context.Context, msg *pubsub.Message) {
		h.deliverToRoom(roomID, msg)
	})
	if err != nil {
		h.logger.Error("failed to subscribe to room", "room_id", roomID, "error", err)
		return
	}

	h.roomSubs[roomID] = sub
}

// unsubscribeFromRoom removes PubSub subscription when no local clients remain
func (h *Hub) unsubscribeFromRoom(roomID uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()

	// Only unsubscribe if no local clients remain in the room
	if room, ok := h.rooms[roomID]; ok && len(room) > 0 {
		return
	}

	if sub, ok := h.roomSubs[roomID]; ok {
		_ = sub.Unsubscribe()
		delete(h.roomSubs, roomID)
	}
}

// deliverToRoom delivers a PubSub message to all local clients in a room
func (h *Hub) deliverToRoom(roomID uuid.UUID, psMsg *pubsub.Message) {
	h.mu.RLock()
	room, ok := h.rooms[roomID]
	if !ok {
		h.mu.RUnlock()
		return
	}

	clients := make([]*Client, 0, len(room))
	for client := range room {
		clients = append(clients, client)
	}
	h.mu.RUnlock()

	msg := &Message{
		Type:      psMsg.Type,
		Payload:   psMsg.Payload,
		Timestamp: time.Now(),
	}

	for _, client := range clients {
		_ = client.Send(msg)
	}
}

// callSignalTypes are the per-call signaling events addressed to one participant.
// A user can have several sockets (phone and laptop, two tabs); each is subscribed to the
// user's topic, so without filtering every socket would receive, and could answer, an
// offer meant for the one socket that actually joined the call.
var callSignalTypes = map[string]bool{
	webrtc.EventTypeCallOffer:        true,
	webrtc.EventTypeCallAnswer:       true,
	webrtc.EventTypeCallICECandidate: true,
	webrtc.EventTypeSFUOffer:         true,
	webrtc.EventTypeSFUAnswer:        true,
	webrtc.EventTypeSFUCandidate:     true,
	webrtc.EventTypeSFUTracks:        true,
}

// callRoomID extracts the room_id of a call payload.
func callRoomID(payload json.RawMessage) (uuid.UUID, bool) {
	var p struct {
		RoomID string `json:"room_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(p.RoomID)
	if err != nil {
		return uuid.Nil, false
	}
	return id, true
}

// shouldDeliverCallSignal reports whether client should receive a call signaling message.
// If some socket of the user joined the call, only that socket gets it. If none is
// recorded (for example just after a reconnect) it falls back to every socket.
func (h *Hub) shouldDeliverCallSignal(client *Client, userID uuid.UUID, msgType string, payload json.RawMessage) bool {
	if !callSignalTypes[msgType] {
		return true
	}
	roomID, ok := callRoomID(payload)
	if !ok {
		return true
	}
	if client.InCall(roomID) {
		return true
	}

	h.mu.RLock()
	defer h.mu.RUnlock()
	for other := range h.clients[userID] {
		if other != client && other.InCall(roomID) {
			return false
		}
	}
	return true
}

// markCallJoined records which socket joined the call and tells the user's other sockets
// that the call was answered elsewhere so they stop ringing. It returns false if the
// payload has no valid room_id.
func (h *Hub) markCallJoined(client *Client, payload json.RawMessage) (uuid.UUID, bool) {
	roomID, ok := callRoomID(payload)
	if !ok {
		return uuid.Nil, false
	}
	client.MarkInCall(roomID)

	h.mu.RLock()
	others := make([]*Client, 0, 2)
	for other := range h.clients[client.UserID()] {
		if other != client {
			others = append(others, other)
		}
	}
	h.mu.RUnlock()

	if len(others) > 0 {
		if msg, err := NewMessage("call.answered_elsewhere", map[string]string{"room_id": roomID.String()}); err == nil {
			for _, other := range others {
				_ = other.Send(msg)
			}
		}
	}
	return roomID, true
}

// subscribeUserToEvents creates PubSub subscription for user-specific events
func (h *Hub) subscribeUserToEvents(client *Client, userID uuid.UUID) {
	topic := pubsub.Topics.User(userID.String())
	h.logger.Info("subscribing user to events", "user_id", userID, "topic", topic)

	sub, err := h.pubsub.Subscribe(context.Background(), topic, func(ctx context.Context, msg *pubsub.Message) {
		h.logger.Info("received pubsub message for user", "user_id", userID, "type", msg.Type, "topic", msg.Topic)
		if !h.shouldDeliverCallSignal(client, userID, msg.Type, msg.Payload) {
			h.logger.Debug("skipping call signal for socket that did not join the call", "user_id", userID, "type", msg.Type)
			return
		}
		wsMsg := &Message{
			Type:      msg.Type,
			Payload:   msg.Payload,
			Timestamp: time.Now(),
		}
		_ = client.Send(wsMsg)
		h.logger.Info("sent message to client", "user_id", userID, "type", msg.Type)
	})
	if err != nil {
		h.logger.Error("failed to subscribe user to events", "user_id", userID, "error", err)
		return
	}

	h.logger.Info("successfully subscribed user to events", "user_id", userID, "topic", topic)

	// Store subscription on client for cleanup (we'll add this tracking)
	client.mu.Lock()
	client.userSub = sub
	client.mu.Unlock()
}

// GetOnlineUserIDs returns IDs of all online users
func (h *Hub) GetOnlineUserIDs() []uuid.UUID {
	h.mu.RLock()
	defer h.mu.RUnlock()

	ids := make([]uuid.UUID, 0, len(h.clients))
	for id := range h.clients {
		ids = append(ids, id)
	}
	return ids
}

// IsUserOnline checks if a user has any active connections
func (h *Hub) IsUserOnline(userID uuid.UUID) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	clients, ok := h.clients[userID]
	return ok && len(clients) > 0
}

const (
	// maxCallDiagPayload bounds a single call.diag message.
	maxCallDiagPayload = 4096
	// maxCallDiagPerWindow limits how many call.diag messages one socket may log per window.
	maxCallDiagPerWindow = 120
	callDiagWindow       = time.Minute
)

// handleCallDiag logs client-side call diagnostics so a real-device call can be followed in
// the server logs. It is never relayed to other users. Messages are size-limited and
// rate-limited per socket so a misbehaving client cannot flood the log.
func (h *Hub) handleCallDiag(client *Client, payload json.RawMessage) {
	if !client.IsAuthenticated() {
		return
	}
	if len(payload) > maxCallDiagPayload || !client.allowDiag(time.Now()) {
		return
	}

	var p struct {
		RoomID string          `json:"room_id"`
		Event  string          `json:"event"`
		Data   json.RawMessage `json:"data"`
		UA     string          `json:"ua"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return
	}
	if len(p.UA) > 200 {
		p.UA = p.UA[:200]
	}

	h.logger.Info("call.diag",
		"user_id", client.UserID(),
		"room_id", p.RoomID,
		"event", p.Event,
		"data", string(p.Data),
		"ua", p.UA,
	)
}
