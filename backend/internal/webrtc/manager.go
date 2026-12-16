// Package webrtc provides WebRTC video calling functionality using Pion SFU.
// This is implemented as a package within the main application (modular monolith)
// to share auth and HTTP context with the rest of the server.
package webrtc

import (
	"context"
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // HMAC-SHA1 is mandated by the TURN REST API / coturn use-auth-secret
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/pubsub"
	pionwebrtc "github.com/pion/webrtc/v3"
)

// ICEServer represents a STUN/TURN server configuration
type ICEServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// DefaultTURNCredentialTTL is how long minted TURN credentials stay valid.
const DefaultTURNCredentialTTL = 6 * time.Hour

// Config holds WebRTC-related configuration
type Config struct {
	STUNURLs []string // e.g., ["stun:stun.l.google.com:19302"]
	TURNURLs []string // e.g., ["turn:your-server:3478"]

	// TURNAuthSecret is the coturn static-auth-secret. Clients never see it: the backend
	// derives short-lived per-user credentials from it (TURN REST API scheme).
	TURNAuthSecret string
	// TURNCredentialTTL bounds the lifetime of minted credentials. Zero means DefaultTURNCredentialTTL.
	TURNCredentialTTL time.Duration

	// now allows tests to control the clock.
	now func() time.Time
}

// MintTURNCredentials derives time-limited TURN credentials following the TURN REST API
// convention understood by coturn's use-auth-secret mode:
//
//	username   = "<expiry unix seconds>:<userID>"
//	credential = base64(HMAC-SHA1(secret, username))
func MintTURNCredentials(secret, userID string, ttl time.Duration, now time.Time) (username, credential string, expiresAt time.Time) {
	expiresAt = now.Add(ttl)
	username = strconv.FormatInt(expiresAt.Unix(), 10) + ":" + userID
	mac := hmac.New(sha1.New, []byte(secret))
	mac.Write([]byte(username))
	credential = base64.StdEncoding.EncodeToString(mac.Sum(nil))
	return username, credential, expiresAt
}

// turnCredentials returns credentials for the given user, or ok=false when TURN is not configured.
func (c *Config) turnCredentials(userID uuid.UUID) (username, credential string, ok bool) {
	if len(c.TURNURLs) == 0 || c.TURNAuthSecret == "" {
		return "", "", false
	}
	ttl := c.TURNCredentialTTL
	if ttl <= 0 {
		ttl = DefaultTURNCredentialTTL
	}
	now := time.Now()
	if c.now != nil {
		now = c.now()
	}
	username, credential, _ = MintTURNCredentials(c.TURNAuthSecret, userID.String(), ttl, now)
	return username, credential, true
}

// GetICEServers returns the ICE server configuration for a client. TURN credentials are
// minted per user on every call, so each call config carries fresh time-limited credentials.
func (c *Config) GetICEServers(userID uuid.UUID) []ICEServer {
	servers := make([]ICEServer, 0, 2)

	if len(c.STUNURLs) > 0 {
		servers = append(servers, ICEServer{URLs: c.STUNURLs})
	}

	if username, credential, ok := c.turnCredentials(userID); ok {
		servers = append(servers, ICEServer{
			URLs:       c.TURNURLs,
			Username:   username,
			Credential: credential,
		})
	}

	return servers
}

// GetPionICEServers returns the ICE servers the SFU itself uses (Pion format).
// Only STUN is returned: the SFU is directly reachable (public IP / UDP mux), so it
// does not need a TURN relay, and static TURN credentials no longer exist.
func (c *Config) GetPionICEServers() []pionwebrtc.ICEServer {
	servers := make([]pionwebrtc.ICEServer, 0, 1)

	if len(c.STUNURLs) > 0 {
		servers = append(servers, pionwebrtc.ICEServer{URLs: c.STUNURLs})
	}

	return servers
}

// Participant represents a user in a call
type Participant struct {
	UserID   uuid.UUID `json:"user_id"`
	Username string    `json:"username"`
}

// Room represents an active video call
type Room struct {
	ID           uuid.UUID `json:"id"`      // Same as conversation ID
	CallID       uuid.UUID `json:"call_id"` // Reference to call_logs entry
	Participants map[uuid.UUID]*Participant
	mu           sync.RWMutex
}

// NewRoom creates a new call room
func NewRoom(id uuid.UUID) *Room {
	return &Room{
		ID:           id,
		Participants: make(map[uuid.UUID]*Participant),
	}
}

// SetCallID sets the database call log ID
func (r *Room) SetCallID(callID uuid.UUID) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.CallID = callID
}

// GetCallID returns the database call log ID
func (r *Room) GetCallID() uuid.UUID {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.CallID
}

// AddParticipant adds a user to the room
func (r *Room) AddParticipant(userID uuid.UUID, username string) *Participant {
	r.mu.Lock()
	defer r.mu.Unlock()

	p := &Participant{
		UserID:   userID,
		Username: username,
	}
	r.Participants[userID] = p
	return p
}

// RemoveParticipant removes a user from the room
func (r *Room) RemoveParticipant(userID uuid.UUID) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.Participants, userID)
}

// GetParticipants returns a copy of the participants list
func (r *Room) GetParticipants() []Participant {
	r.mu.RLock()
	defer r.mu.RUnlock()

	participants := make([]Participant, 0, len(r.Participants))
	for _, p := range r.Participants {
		participants = append(participants, *p)
	}
	return participants
}

// ParticipantCount returns the number of participants
func (r *Room) ParticipantCount() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return len(r.Participants)
}

// HasParticipant checks if a user is in the room
func (r *Room) HasParticipant(userID uuid.UUID) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, ok := r.Participants[userID]
	return ok
}

// Manager handles WebRTC call rooms
type Manager struct {
	rooms  map[uuid.UUID]*Room
	mu     sync.RWMutex
	config *Config
	pubsub pubsub.PubSub
	logger *slog.Logger
}

// NewManager creates a new WebRTC manager
func NewManager(cfg *Config, ps pubsub.PubSub, logger *slog.Logger) *Manager {
	return &Manager{
		rooms:  make(map[uuid.UUID]*Room),
		config: cfg,
		pubsub: ps,
		logger: logger,
	}
}

// GetOrCreateRoom gets an existing room or creates a new one
func (m *Manager) GetOrCreateRoom(roomID uuid.UUID) *Room {
	m.mu.Lock()
	defer m.mu.Unlock()

	if room, ok := m.rooms[roomID]; ok {
		return room
	}

	room := NewRoom(roomID)
	m.rooms[roomID] = room
	return room
}

// GetRoom returns a room if it exists
func (m *Manager) GetRoom(roomID uuid.UUID) *Room {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.rooms[roomID]
}

// DeleteRoom removes an empty room
func (m *Manager) DeleteRoom(roomID uuid.UUID) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.rooms, roomID)
}

// JoinCall adds a user to a call and notifies other participants
func (m *Manager) JoinCall(ctx context.Context, roomID, userID uuid.UUID, username string) (*Room, error) {
	room := m.GetOrCreateRoom(roomID)

	// Get existing participants before adding the new one
	existingParticipants := room.GetParticipants()

	room.AddParticipant(userID, username)

	// Notify other participants via pubsub (send to each user's topic)
	event := CallParticipantEvent{
		RoomID:   roomID,
		UserID:   userID,
		Username: username,
		Action:   "joined",
	}

	payloadBytes, _ := json.Marshal(event)

	// Send to each existing participant's user topic
	for _, p := range existingParticipants {
		if p.UserID == userID {
			continue // Skip the user who just joined
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(p.UserID.String()),
			Type:    EventTypeCallParticipantJoined,
			Payload: payloadBytes,
		}
		_ = m.pubsub.Publish(ctx, msg.Topic, msg)
	}

	m.logger.Info("user joined call", "room_id", roomID, "user_id", userID)
	return room, nil
}

// LeaveCall removes a user from a call
func (m *Manager) LeaveCall(ctx context.Context, roomID, userID uuid.UUID, username string) {
	room := m.GetRoom(roomID)
	if room == nil {
		return
	}

	// Get remaining participants before removing this user
	remainingParticipants := room.GetParticipants()

	room.RemoveParticipant(userID)

	// Notify remaining participants via pubsub (send to each user's topic)
	event := CallParticipantEvent{
		RoomID:   roomID,
		UserID:   userID,
		Username: username,
		Action:   "left",
	}

	payloadBytes, _ := json.Marshal(event)

	// Send to each remaining participant's user topic
	for _, p := range remainingParticipants {
		if p.UserID == userID {
			continue // Skip the user who is leaving
		}
		msg := &pubsub.Message{
			Topic:   pubsub.Topics.User(p.UserID.String()),
			Type:    EventTypeCallParticipantLeft,
			Payload: payloadBytes,
		}
		_ = m.pubsub.Publish(ctx, msg.Topic, msg)
	}

	// Clean up empty rooms
	if room.ParticipantCount() == 0 {
		m.DeleteRoom(roomID)
		m.logger.Info("call ended (no participants)", "room_id", roomID)
	}

	m.logger.Info("user left call", "room_id", roomID, "user_id", userID)
}

// RoomsForUser returns the IDs of every room the user is currently a participant of.
func (m *Manager) RoomsForUser(userID uuid.UUID) []uuid.UUID {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var rooms []uuid.UUID
	for roomID, room := range m.rooms {
		if room.HasParticipant(userID) {
			rooms = append(rooms, roomID)
		}
	}
	return rooms
}

// HandleDisconnect cleans up a user from all rooms (used for unexpected disconnects)
func (m *Manager) HandleDisconnect(ctx context.Context, userID uuid.UUID) {
	// 1. Identify rooms the user is in.
	// We hold the lock only to iterate the map. We don't want to hold it while calling LeaveCall
	// because LeaveCall might try to lock m.mu again (via DeleteRoom).
	var roomsToLeave []uuid.UUID

	m.mu.RLock()
	for roomID, room := range m.rooms {
		if room.HasParticipant(userID) {
			roomsToLeave = append(roomsToLeave, roomID)
		}
	}
	m.mu.RUnlock()

	// 2. Remove user from those rooms
	for _, roomID := range roomsToLeave {
		m.logger.Info("cleaning up disconnected user from room", "user_id", userID, "room_id", roomID)
		// We might not have the username here, but LeaveCall mainly uses it for logging/notification.
		// We can try to get it from the room before leaving if needed, or pass empty.
		// The current LeaveCall implementation passes username to event.
		// Optimally we get it from the participant struct in the room.

		var username string
		room := m.GetRoom(roomID)
		if room != nil {
			room.mu.RLock()
			if p, ok := room.Participants[userID]; ok {
				username = p.Username
			}
			room.mu.RUnlock()
		}

		m.LeaveCall(ctx, roomID, userID, username)
	}
}

// GetConfig returns the ICE server configuration
func (m *Manager) GetConfig() *Config {
	return m.config
}

// GetActiveRooms returns a list of active room IDs (for monitoring)
func (m *Manager) GetActiveRooms() []uuid.UUID {
	m.mu.RLock()
	defer m.mu.RUnlock()

	rooms := make([]uuid.UUID, 0, len(m.rooms))
	for id := range m.rooms {
		rooms = append(rooms, id)
	}
	return rooms
}
