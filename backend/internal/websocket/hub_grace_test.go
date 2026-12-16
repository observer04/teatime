package websocket

import (
	"context"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/pubsub"
	"github.com/observer/teatime/internal/webrtc"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type graceFixture struct {
	hub  *Hub
	mgr  *webrtc.Manager
	sfu  *webrtc.SFU
	ps   pubsub.PubSub
	user uuid.UUID
}

func newGraceFixture(t *testing.T, grace time.Duration) *graceFixture {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	ps := pubsub.NewMemoryPubSub()
	t.Cleanup(func() { _ = ps.Close() })

	mgr := webrtc.NewManager(&webrtc.Config{}, ps, logger)
	sfu := webrtc.NewSFU(&webrtc.SFUConfig{}, ps, logger)
	hub := NewHub(nil, nil, nil, nil, ps, logger)
	hub.SetCallHandler(webrtc.NewCallHandler(mgr, nil, nil, ps, logger))
	hub.SetSFUHandler(webrtc.NewSFUHandler(sfu, mgr, nil, nil, ps, logger))
	hub.SetCallDisconnectGrace(grace)

	return &graceFixture{hub: hub, mgr: mgr, sfu: sfu, ps: ps, user: uuid.New()}
}

func (f *graceFixture) newClient(t *testing.T) *Client {
	t.Helper()
	c := &Client{
		send:   make(chan []byte, 256),
		rooms:  make(map[uuid.UUID]bool),
		logger: f.hub.logger,
	}
	c.SetUser(f.user, "alice")
	f.hub.registerUserClient(c, f.user)
	return c
}

// joinCalls puts the user into a P2P room and an SFU room without any room.join.
func (f *graceFixture) joinCalls(t *testing.T) (p2pRoom, sfuRoom uuid.UUID) {
	t.Helper()
	p2pRoom, sfuRoom = uuid.New(), uuid.New()
	_, err := f.mgr.JoinCall(context.Background(), p2pRoom, f.user, "alice")
	require.NoError(t, err)
	p, err := f.sfu.JoinRoom(context.Background(), sfuRoom, f.user, "alice")
	require.NoError(t, err)
	t.Cleanup(func() { _ = p.Close() })
	return p2pRoom, sfuRoom
}

func (f *graceFixture) inCalls(p2pRoom, sfuRoom uuid.UUID) (p2p, sfu bool) {
	if r := f.mgr.GetRoom(p2pRoom); r != nil {
		p2p = r.HasParticipant(f.user)
	}
	if r := f.sfu.GetRoom(sfuRoom); r != nil {
		sfu = r.GetParticipant(f.user) != nil
	}
	return p2p, sfu
}

func TestHub_CallCleanup_RunsAfterGracePeriod(t *testing.T) {
	f := newGraceFixture(t, 150*time.Millisecond)
	c := f.newClient(t)
	p2pRoom, sfuRoom := f.joinCalls(t)

	f.hub.handleUnregister(c)

	// Still in both calls during the grace period.
	p2p, sfu := f.inCalls(p2pRoom, sfuRoom)
	assert.True(t, p2p && sfu, "user must stay in calls during the grace period")

	require.Eventually(t, func() bool {
		p2p, sfu := f.inCalls(p2pRoom, sfuRoom)
		return !p2p && !sfu
	}, 3*time.Second, 20*time.Millisecond, "ghost must be removed from SFU and P2P rooms after the grace period")
	assert.Nil(t, f.mgr.GetRoom(p2pRoom))
	assert.Nil(t, f.sfu.GetRoom(sfuRoom))
}

func TestHub_CallCleanup_CancelledByReconnect(t *testing.T) {
	f := newGraceFixture(t, 150*time.Millisecond)
	old := f.newClient(t)
	p2pRoom, sfuRoom := f.joinCalls(t)

	f.hub.handleUnregister(old)
	time.Sleep(50 * time.Millisecond)
	fresh := f.newClient(t) // token refresh: same user, new socket

	time.Sleep(400 * time.Millisecond) // well past the grace period
	p2p, sfu := f.inCalls(p2pRoom, sfuRoom)
	assert.True(t, p2p, "P2P membership must survive a quick reconnect")
	assert.True(t, sfu, "SFU membership must survive a quick reconnect")

	f.hub.mu.RLock()
	assert.Empty(t, f.hub.pendingCallCleanup)
	f.hub.mu.RUnlock()

	// The replacement socket is the one that counts now: closing it starts a new grace period.
	f.hub.handleUnregister(fresh)
	require.Eventually(t, func() bool {
		p2p, sfu := f.inCalls(p2pRoom, sfuRoom)
		return !p2p && !sfu
	}, 3*time.Second, 20*time.Millisecond)
}

func TestHub_CallCleanup_RestoredSocketReceivesRoomCallEvents(t *testing.T) {
	f := newGraceFixture(t, time.Second)
	old := f.newClient(t)

	roomID := uuid.New()
	old.JoinRoom(roomID)
	f.hub.mu.Lock()
	f.hub.rooms[roomID] = map[*Client]bool{old: true}
	f.hub.mu.Unlock()
	f.hub.subscribeToRoom(roomID)

	f.hub.handleUnregister(old)
	fresh := f.newClient(t)

	assert.True(t, fresh.IsInRoom(roomID), "reconnected socket must be put back into its rooms")

	// call.ready is a room-level pubsub event.
	require.NoError(t, f.ps.Publish(context.Background(), pubsub.Topics.Room(roomID.String()), &pubsub.Message{
		Topic:   pubsub.Topics.Room(roomID.String()),
		Type:    webrtc.EventTypeCallReady,
		Payload: []byte(`{"room_id":"` + roomID.String() + `"}`),
	}))

	select {
	case raw := <-fresh.send:
		assert.Contains(t, string(raw), webrtc.EventTypeCallReady)
	case <-time.After(2 * time.Second):
		t.Fatal("re-registered socket did not receive the room's call event")
	}
}

func TestHub_CallCleanup_NotTriggeredWhileAnotherSocketOpen(t *testing.T) {
	f := newGraceFixture(t, 50*time.Millisecond)
	a := f.newClient(t)
	_ = f.newClient(t)
	p2pRoom, sfuRoom := f.joinCalls(t)

	f.hub.handleUnregister(a)
	time.Sleep(300 * time.Millisecond)

	p2p, sfu := f.inCalls(p2pRoom, sfuRoom)
	assert.True(t, p2p && sfu, "user still has a socket, so they stay in the call")
}

func TestHub_CallCleanup_ZeroGraceIsImmediate(t *testing.T) {
	f := newGraceFixture(t, 0)
	c := f.newClient(t)
	p2pRoom, sfuRoom := f.joinCalls(t)

	f.hub.handleUnregister(c)

	p2p, sfu := f.inCalls(p2pRoom, sfuRoom)
	assert.False(t, p2p || sfu)
}
