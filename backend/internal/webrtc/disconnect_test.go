package webrtc

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/pubsub"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeCallStore records the call bookkeeping done by the leave and disconnect paths.
type fakeCallStore struct {
	mu     sync.Mutex
	left   map[uuid.UUID][]uuid.UUID // callID -> users with left_at recorded
	ended  []uuid.UUID
	events []string
}

func newFakeCallStore() *fakeCallStore {
	return &fakeCallStore{left: make(map[uuid.UUID][]uuid.UUID)}
}

func (f *fakeCallStore) CreateCallLog(context.Context, uuid.UUID, uuid.UUID, database.CallType) (*database.CallLog, error) {
	return &database.CallLog{ID: uuid.New()}, nil
}
func (f *fakeCallStore) UpdateCallStatus(context.Context, uuid.UUID, database.CallStatus) error {
	return nil
}
func (f *fakeCallStore) StartCall(context.Context, uuid.UUID) error { return nil }
func (f *fakeCallStore) EndCall(_ context.Context, callID uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ended = append(f.ended, callID)
	f.events = append(f.events, "end")
	return nil
}
func (f *fakeCallStore) AddParticipant(context.Context, uuid.UUID, uuid.UUID) error { return nil }
func (f *fakeCallStore) RemoveParticipant(_ context.Context, callID, userID uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.left[callID] = append(f.left[callID], userID)
	f.events = append(f.events, "left")
	return nil
}
func (f *fakeCallStore) GetCallLog(context.Context, uuid.UUID) (*database.CallLog, error) {
	return &database.CallLog{}, nil
}
func (f *fakeCallStore) IsCallActive(context.Context, uuid.UUID) (bool, error) { return true, nil }
func (f *fakeCallStore) GetActiveCallID(context.Context, uuid.UUID) (uuid.UUID, error) {
	return uuid.Nil, nil
}

func (f *fakeCallStore) snapshot() (left map[uuid.UUID][]uuid.UUID, ended []uuid.UUID, events []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	left = make(map[uuid.UUID][]uuid.UUID, len(f.left))
	for k, v := range f.left {
		left[k] = append([]uuid.UUID(nil), v...)
	}
	return left, append([]uuid.UUID(nil), f.ended...), append([]string(nil), f.events...)
}

func collectTypes(t *testing.T, ps pubsub.PubSub, userID uuid.UUID) (func() []string, func()) {
	t.Helper()
	var mu sync.Mutex
	var types []string
	sub, err := ps.Subscribe(context.Background(), pubsub.Topics.User(userID.String()), func(_ context.Context, msg *pubsub.Message) {
		mu.Lock()
		defer mu.Unlock()
		types = append(types, msg.Type)
	})
	require.NoError(t, err)
	get := func() []string {
		// The memory pubsub delivers asynchronously.
		time.Sleep(100 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), types...)
	}
	return get, func() { _ = sub.Unsubscribe() }
}

func TestSFUHandler_HandleDisconnect_RemovesGhostAndEndsCall(t *testing.T) {
	handler, sfu, _, ps := newTestSFUHandler(t)
	store := newFakeCallStore()
	handler.callRepo = store
	ctx := context.Background()

	roomID, callID := uuid.New(), uuid.New()
	aliceID, bobID := uuid.New(), uuid.New()
	room := addSFURoomParticipant(t, sfu, roomID, aliceID, "alice")
	addSFURoomParticipant(t, sfu, roomID, bobID, "bob")
	room.SetCallID(callID)

	bobEvents, stop := collectTypes(t, ps, bobID)
	defer stop()

	// Alice never sent room.join and her socket just dropped.
	handler.HandleDisconnect(ctx, aliceID, "alice")

	require.NotNil(t, sfu.GetRoom(roomID), "bob is still in the room")
	assert.Nil(t, room.GetParticipant(aliceID))
	assert.Contains(t, bobEvents(), EventTypeCallParticipantLeft)
	left, ended, _ := store.snapshot()
	assert.Equal(t, []uuid.UUID{aliceID}, left[callID], "left_at must be recorded for alice")
	assert.Empty(t, ended, "call continues while bob remains")

	// Bob drops too: room empties, DB call ends.
	handler.HandleDisconnect(ctx, bobID, "bob")

	assert.Nil(t, sfu.GetRoom(roomID))
	left, ended, events := store.snapshot()
	assert.Equal(t, []uuid.UUID{aliceID, bobID}, left[callID])
	assert.Equal(t, []uuid.UUID{callID}, ended)
	assert.Equal(t, []string{"left", "left", "end"}, events, "left_at precedes the call ending")
}

func TestSFUHandler_HandleDisconnect_LeavesEveryRoom(t *testing.T) {
	handler, sfu, _, _ := newTestSFUHandler(t)
	store := newFakeCallStore()
	handler.callRepo = store
	ctx := context.Background()

	userID := uuid.New()
	var rooms []*SFURoom
	for i := 0; i < 3; i++ {
		r := addSFURoomParticipant(t, sfu, uuid.New(), userID, "alice")
		r.SetCallID(uuid.New())
		rooms = append(rooms, r)
	}

	handler.HandleDisconnect(ctx, userID, "alice")

	for _, r := range rooms {
		assert.Nil(t, sfu.GetRoom(r.ID), "room %s should be gone", r.ID)
	}
	_, ended, _ := store.snapshot()
	assert.Len(t, ended, 3)
	assert.Empty(t, sfu.RoomsForUser(userID))
}

func TestSFUHandler_HandleDisconnect_NoRoomsIsNoop(t *testing.T) {
	handler, _, _, _ := newTestSFUHandler(t)
	assert.NotPanics(t, func() { handler.HandleDisconnect(context.Background(), uuid.New(), "nobody") })
}

func TestSFUHandler_LeaveRecordsLeftAt(t *testing.T) {
	handler, sfu, _, _ := newTestSFUHandler(t)
	store := newFakeCallStore()
	handler.callRepo = store

	roomID, callID, aliceID, bobID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	room := addSFURoomParticipant(t, sfu, roomID, aliceID, "alice")
	addSFURoomParticipant(t, sfu, roomID, bobID, "bob")
	room.SetCallID(callID)

	payload, _ := json.Marshal(CallLeavePayload{RoomID: roomID.String()})
	require.NoError(t, handler.HandleSFULeave(context.Background(), &SignalingContext{UserID: aliceID, Username: "alice"}, payload))
	// A repeated leave must not record anything twice or notify again.
	require.NoError(t, handler.HandleSFULeave(context.Background(), &SignalingContext{UserID: aliceID, Username: "alice"}, payload))

	left, ended, _ := store.snapshot()
	assert.Equal(t, []uuid.UUID{aliceID}, left[callID])
	assert.Empty(t, ended)
}

func TestSFUHandler_ParticipantLostRunsLeavePath(t *testing.T) {
	handler, sfu, _, _ := newTestSFUHandler(t)
	store := newFakeCallStore()
	handler.callRepo = store

	roomID, callID, aliceID := uuid.New(), uuid.New(), uuid.New()
	room := addSFURoomParticipant(t, sfu, roomID, aliceID, "alice")
	room.SetCallID(callID)
	p := room.GetParticipant(aliceID)

	sfu.mu.RLock()
	lost := sfu.onParticipantLost
	sfu.mu.RUnlock()
	require.NotNil(t, lost)

	// A stale participant object (e.g. replaced by a rejoin) must not evict the current one.
	lost(room, &SFUParticipant{UserID: aliceID, Username: "alice"})
	assert.NotNil(t, room.GetParticipant(aliceID))

	lost(room, p)
	assert.Nil(t, sfu.GetRoom(roomID))
	_, ended, _ := store.snapshot()
	assert.Equal(t, []uuid.UUID{callID}, ended)
}

func TestCallHandler_HandleDisconnect_EndsCallAndRecordsLeftAt(t *testing.T) {
	handler, mgr, ps := newTestCallHandler(t)
	store := newFakeCallStore()
	handler.callRepo = store
	ctx := context.Background()

	roomID, callID := uuid.New(), uuid.New()
	aliceID, bobID := uuid.New(), uuid.New()
	room, err := mgr.JoinCall(ctx, roomID, aliceID, "alice")
	require.NoError(t, err)
	_, err = mgr.JoinCall(ctx, roomID, bobID, "bob")
	require.NoError(t, err)
	room.SetCallID(callID)

	bobEvents, stop := collectTypes(t, ps, bobID)
	defer stop()

	handler.HandleDisconnect(ctx, aliceID, "alice")

	assert.Contains(t, bobEvents(), EventTypeCallParticipantLeft)
	left, ended, _ := store.snapshot()
	assert.Equal(t, []uuid.UUID{aliceID}, left[callID])
	assert.Empty(t, ended)

	handler.HandleDisconnect(ctx, bobID, "bob")

	assert.Nil(t, mgr.GetRoom(roomID))
	left, ended, _ = store.snapshot()
	assert.Equal(t, []uuid.UUID{aliceID, bobID}, left[callID])
	assert.Equal(t, []uuid.UUID{callID}, ended)
}

func TestCallHandler_HandleLeave_IsIdempotent(t *testing.T) {
	handler, mgr, _ := newTestCallHandler(t)
	store := newFakeCallStore()
	handler.callRepo = store
	ctx := context.Background()

	roomID, callID, aliceID, bobID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	room, _ := mgr.JoinCall(ctx, roomID, aliceID, "alice")
	_, _ = mgr.JoinCall(ctx, roomID, bobID, "bob")
	room.SetCallID(callID)

	payload, _ := json.Marshal(CallLeavePayload{RoomID: roomID.String()})
	sig := &SignalingContext{UserID: aliceID, Username: "alice"}
	require.NoError(t, handler.HandleLeave(ctx, sig, payload))
	require.NoError(t, handler.HandleLeave(ctx, sig, payload))

	left, ended, _ := store.snapshot()
	assert.Equal(t, []uuid.UUID{aliceID}, left[callID])
	assert.Empty(t, ended)
}
