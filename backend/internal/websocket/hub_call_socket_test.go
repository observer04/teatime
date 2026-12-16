package websocket

import (
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/webrtc"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func drainTypes(c *Client) []string {
	var types []string
	for {
		select {
		case raw := <-c.send:
			var m struct {
				Type string `json:"type"`
			}
			_ = json.Unmarshal(raw, &m)
			types = append(types, m.Type)
		default:
			return types
		}
	}
}

func joinPayload(room uuid.UUID) json.RawMessage {
	b, _ := json.Marshal(map[string]string{"room_id": room.String()})
	return b
}

func TestCallSignalsReachOnlyTheSocketThatJoined(t *testing.T) {
	f := newGraceFixture(t, time.Minute)
	phone := f.newClient(t)
	laptop := f.newClient(t)
	room := uuid.New()

	_, ok := f.hub.markCallJoined(laptop, joinPayload(room))
	require.True(t, ok)

	payload := joinPayload(room)
	for _, typ := range []string{webrtc.EventTypeCallOffer, webrtc.EventTypeCallAnswer, webrtc.EventTypeCallICECandidate, webrtc.EventTypeSFUOffer, webrtc.EventTypeSFUCandidate} {
		assert.True(t, f.hub.shouldDeliverCallSignal(laptop, f.user, typ, payload), "joined socket receives %s", typ)
		assert.False(t, f.hub.shouldDeliverCallSignal(phone, f.user, typ, payload), "idle socket must not receive %s", typ)
	}

	// Non-signaling events and other rooms are unaffected.
	assert.True(t, f.hub.shouldDeliverCallSignal(phone, f.user, webrtc.EventTypeCallIncoming, payload))
	assert.True(t, f.hub.shouldDeliverCallSignal(phone, f.user, webrtc.EventTypeCallOffer, joinPayload(uuid.New())))
}

func TestCallSignalsFallBackToAllSocketsWhenNoneJoined(t *testing.T) {
	f := newGraceFixture(t, time.Minute)
	a := f.newClient(t)
	b := f.newClient(t)
	payload := joinPayload(uuid.New())

	assert.True(t, f.hub.shouldDeliverCallSignal(a, f.user, webrtc.EventTypeCallOffer, payload))
	assert.True(t, f.hub.shouldDeliverCallSignal(b, f.user, webrtc.EventTypeCallOffer, payload))
}

func TestLeavingTheCallStopsTargetedDelivery(t *testing.T) {
	f := newGraceFixture(t, time.Minute)
	phone := f.newClient(t)
	laptop := f.newClient(t)
	room := uuid.New()
	_, _ = f.hub.markCallJoined(laptop, joinPayload(room))

	f.hub.handleCallLeave(laptop, joinPayload(room))

	assert.False(t, laptop.InCall(room))
	assert.True(t, f.hub.shouldDeliverCallSignal(phone, f.user, webrtc.EventTypeCallOffer, joinPayload(room)))
}

func TestJoiningTellsOtherSocketsAnsweredElsewhere(t *testing.T) {
	f := newGraceFixture(t, time.Minute)
	phone := f.newClient(t)
	laptop := f.newClient(t)
	room := uuid.New()

	_, ok := f.hub.markCallJoined(laptop, joinPayload(room))
	require.True(t, ok)

	assert.Equal(t, []string{"call.answered_elsewhere"}, drainTypes(phone))
	assert.Empty(t, drainTypes(laptop))
}

func TestCallDiagIsLoggedWithUserAndRoomAndRateLimited(t *testing.T) {
	var buf strings.Builder
	f := newGraceFixture(t, time.Minute)
	f.hub.logger = slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	c := f.newClient(t)
	room := uuid.New()

	payload, _ := json.Marshal(map[string]any{
		"room_id": room.String(),
		"event":   "ice_connection_state",
		"data":    map[string]string{"state": "failed"},
		"ua":      "TestAgent/1.0",
	})
	f.hub.handleCallDiag(c, payload)

	out := buf.String()
	assert.Contains(t, out, "call.diag")
	assert.Contains(t, out, "user_id="+f.user.String())
	assert.Contains(t, out, "room_id="+room.String())
	assert.Contains(t, out, "ice_connection_state")
	assert.Contains(t, out, "TestAgent/1.0")

	// Over the per-window budget the message is dropped.
	buf.Reset()
	for i := 0; i < maxCallDiagPerWindow+10; i++ {
		f.hub.handleCallDiag(c, payload)
	}
	assert.LessOrEqual(t, strings.Count(buf.String(), "call.diag"), maxCallDiagPerWindow)

	// Oversized payloads are ignored.
	buf.Reset()
	c2 := f.newClient(t)
	big, _ := json.Marshal(map[string]string{"room_id": room.String(), "event": strings.Repeat("x", maxCallDiagPayload)})
	f.hub.handleCallDiag(c2, big)
	assert.Empty(t, buf.String())
}
