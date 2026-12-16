package websocket

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

// TestWritePump_OneMessagePerFrame queues several messages before the pump
// starts so it sees a backlog, and asserts that each arrives as its own frame.
func TestWritePump_OneMessagePerFrame(t *testing.T) {
	const total = 20

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	upgrader := websocket.Upgrader{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		client := &Client{
			conn:   conn,
			send:   make(chan []byte, 256),
			rooms:  make(map[uuid.UUID]bool),
			logger: slog.New(slog.NewTextHandler(&strings.Builder{}, nil)),
		}
		for i := 0; i < total; i++ {
			if err := client.Send(&Message{Type: "call.ice_candidate", Payload: json.RawMessage(fmt.Sprintf(`{"n":%d}`, i))}); err != nil {
				t.Errorf("send %d: %v", i, err)
			}
		}
		client.WritePump(ctx)
	}))
	defer server.Close()

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()

	for i := 0; i < total; i++ {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read frame %d: %v", i, err)
		}
		if strings.ContainsRune(string(data), '\n') {
			t.Fatalf("frame %d contains multiple messages: %q", i, data)
		}
		var msg struct {
			Type    string `json:"type"`
			Payload struct {
				N int `json:"n"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(data, &msg); err != nil {
			t.Fatalf("frame %d is not a single JSON document: %v (%q)", i, err, data)
		}
		if msg.Payload.N != i {
			t.Fatalf("frame %d out of order: got n=%d", i, msg.Payload.N)
		}
	}
}
