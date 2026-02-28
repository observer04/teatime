package domain

import (
	"time"

	"github.com/google/uuid"
)

// CallMode indicates whether a call uses P2P or SFU routing.
type CallMode string

const (
	CallModeP2P CallMode = "p2p"
	CallModeSFU CallMode = "sfu"
)

// CallStatus represents the lifecycle state of a call.
type CallStatus string

const (
	CallStatusRinging   CallStatus = "ringing"
	CallStatusActive    CallStatus = "active"
	CallStatusEnded     CallStatus = "ended"
	CallStatusMissed    CallStatus = "missed"
	CallStatusDeclined  CallStatus = "declined"
	CallStatusCancelled CallStatus = "cancelled"
)

// CallType represents the media type of a call.
type CallType string

const (
	CallTypeVideo CallType = "video"
	CallTypeAudio CallType = "audio"
)

// ActiveCall represents an in-progress call tracked in server memory.
// It is the single source of truth for whether a user is in a call,
// which mode (P2P/SFU) is active, and what the DB call log ID is.
type ActiveCall struct {
	RoomID    uuid.UUID            // Same as conversation ID
	CallLogID uuid.UUID            // FK into call_logs table
	Mode      CallMode             // p2p or sfu
	Initiator uuid.UUID            // Who started the call
	Members   map[uuid.UUID]string // userID → username
	CreatedAt time.Time            // When the call started ringing
}

// CallParticipant represents a user who joined a call.
type CallParticipant struct {
	UserID   uuid.UUID `json:"user_id"`
	Username string    `json:"username"`
}
