package websocket

import (
	"errors"
	"testing"

	"github.com/gorilla/websocket"
)

func TestIsUnexpectedReadError(t *testing.T) {
	for _, code := range []int{
		websocket.CloseNormalClosure,
		websocket.CloseGoingAway,
		websocket.CloseNoStatusReceived,
		websocket.CloseAbnormalClosure,
	} {
		if isUnexpectedReadError(&websocket.CloseError{Code: code}) {
			t.Fatalf("close code %d should not be logged as unexpected", code)
		}
	}
	for _, code := range []int{websocket.CloseProtocolError, websocket.CloseInternalServerErr} {
		if !isUnexpectedReadError(&websocket.CloseError{Code: code}) {
			t.Fatalf("close code %d should be logged", code)
		}
	}
	if isUnexpectedReadError(errors.New("i/o timeout")) {
		t.Fatal("non-close errors are not reported by this helper")
	}
}
