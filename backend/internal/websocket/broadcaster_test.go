package websocket

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/pubsub"
)

func collect(t *testing.T, ps pubsub.PubSub, topic string) <-chan *pubsub.Message {
	t.Helper()
	ch := make(chan *pubsub.Message, 4)
	if _, err := ps.Subscribe(context.Background(), topic, func(_ context.Context, m *pubsub.Message) { ch <- m }); err != nil {
		t.Fatal(err)
	}
	return ch
}

func next(t *testing.T, ch <-chan *pubsub.Message) *pubsub.Message {
	t.Helper()
	select {
	case m := <-ch:
		return m
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for broadcast")
		return nil
	}
}

func TestBroadcastMemberUpdated(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	b := NewPubSubBroadcaster(ps)
	conv, target, admin := uuid.New(), uuid.New(), uuid.New()
	room := collect(t, ps, pubsub.Topics.Room(conv.String()))

	if err := b.BroadcastMemberUpdated(context.Background(), conv, target, "bob", "admin", admin); err != nil {
		t.Fatal(err)
	}

	msg := next(t, room)
	if msg.Type != EventTypeMemberUpdated {
		t.Fatalf("type = %q, want %q", msg.Type, EventTypeMemberUpdated)
	}
	var p MemberUpdatedPayload
	if err := json.Unmarshal(msg.Payload, &p); err != nil {
		t.Fatal(err)
	}
	if p.UserID != target || p.Role != "admin" || p.Username != "bob" || p.UpdatedBy != admin || p.ConversationID != conv {
		t.Fatalf("unexpected payload: %+v", p)
	}
}

func TestBroadcastMemberJoinedAlsoNotifiesNewMember(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	b := NewPubSubBroadcaster(ps)
	conv, newcomer, admin := uuid.New(), uuid.New(), uuid.New()
	room := collect(t, ps, pubsub.Topics.Room(conv.String()))
	user := collect(t, ps, pubsub.Topics.User(newcomer.String()))

	if err := b.BroadcastMemberJoined(context.Background(), conv, newcomer, "carol", "member", admin); err != nil {
		t.Fatal(err)
	}
	if got := next(t, room).Type; got != EventTypeMemberJoined {
		t.Fatalf("room event = %q", got)
	}
	if got := next(t, user).Type; got != EventTypeMemberJoined {
		t.Fatalf("user event = %q", got)
	}
}

func TestBroadcastRoomUpdatedDescriptionSemantics(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	b := NewPubSubBroadcaster(ps)
	conv, admin := uuid.New(), uuid.New()
	room := collect(t, ps, pubsub.Topics.Room(conv.String()))

	// Description untouched: key is absent.
	if err := b.BroadcastRoomUpdated(context.Background(), conv, "New name", nil, admin); err != nil {
		t.Fatal(err)
	}
	var raw map[string]any
	if err := json.Unmarshal(next(t, room).Payload, &raw); err != nil {
		t.Fatal(err)
	}
	if _, ok := raw["description"]; ok {
		t.Fatal("description key must be absent when unchanged")
	}

	// Description cleared: key present and empty.
	empty := ""
	if err := b.BroadcastRoomUpdated(context.Background(), conv, "New name", &empty, admin); err != nil {
		t.Fatal(err)
	}
	raw = nil
	if err := json.Unmarshal(next(t, room).Payload, &raw); err != nil {
		t.Fatal(err)
	}
	if v, ok := raw["description"]; !ok || v != "" {
		t.Fatalf("description = %v (present=%v), want empty string present", v, ok)
	}
}
