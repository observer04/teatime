package webrtc

import (
	"context"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/database"
)

// CallStore is the subset of the call repository used by the signaling handlers.
// It exists so the join/leave/disconnect bookkeeping can be unit tested without a database.
type CallStore interface {
	CreateCallLog(ctx context.Context, conversationID, initiatorID uuid.UUID, callType database.CallType) (*database.CallLog, error)
	UpdateCallStatus(ctx context.Context, callID uuid.UUID, status database.CallStatus) error
	StartCall(ctx context.Context, callID uuid.UUID) error
	EndCall(ctx context.Context, callID uuid.UUID) error
	AddParticipant(ctx context.Context, callID, userID uuid.UUID) error
	RemoveParticipant(ctx context.Context, callID, userID uuid.UUID) error
	GetCallLog(ctx context.Context, callID uuid.UUID) (*database.CallLog, error)
	IsCallActive(ctx context.Context, callID uuid.UUID) (bool, error)
	GetActiveCallID(ctx context.Context, roomID uuid.UUID) (uuid.UUID, error)
}

var _ CallStore = (*database.CallRepository)(nil)
