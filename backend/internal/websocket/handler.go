package websocket

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/gorilla/websocket"
)

// Handler handles WebSocket upgrade requests.
type Handler struct {
	hub            *Hub
	logger         *slog.Logger
	allowedOrigin  string
	allowAnyOrigin bool
	upgrader       websocket.Upgrader
}

// NewHandler creates a WebSocket handler. Browser WebSocket handshakes are
// protected with an Origin check because CORS middleware does not apply to the
// WebSocket protocol.
func NewHandler(hub *Hub, logger *slog.Logger) *Handler {
	h := &Handler{
		hub:            hub,
		logger:         logger,
		allowedOrigin:  os.Getenv("APP_BASE_URL"),
		allowAnyOrigin: os.Getenv("APP_ENV") != "production",
	}
	h.upgrader = websocket.Upgrader{
		ReadBufferSize:  1024,
		WriteBufferSize: 1024,
		CheckOrigin:     h.checkOrigin,
	}
	return h
}

func canonicalOrigin(raw string) (string, bool) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", false
	}
	return strings.ToLower(parsed.Scheme + "://" + parsed.Host), true
}

func originAllowed(origin, configuredOrigin, requestHost string, allowAny bool) bool {
	if allowAny || strings.TrimSpace(origin) == "" {
		// Native clients and command-line tools commonly omit Origin. The
		// cross-site WebSocket threat is browser-specific.
		return true
	}

	canonical, ok := canonicalOrigin(origin)
	if !ok {
		return false
	}

	originURL, _ := url.Parse(canonical)
	if strings.EqualFold(originURL.Host, requestHost) {
		return true
	}

	allowed, ok := canonicalOrigin(configuredOrigin)
	return ok && canonical == allowed
}

func (h *Handler) checkOrigin(r *http.Request) bool {
	allowed := originAllowed(
		r.Header.Get("Origin"),
		h.allowedOrigin,
		r.Host,
		h.allowAnyOrigin,
	)
	if !allowed {
		h.logger.Warn("rejected websocket origin",
			"origin", r.Header.Get("Origin"),
			"host", r.Host,
		)
	}
	return allowed
}

// ServeHTTP upgrades HTTP to WebSocket and handles the connection.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		h.logger.Warn("websocket upgrade failed", "error", err, "remote_addr", r.RemoteAddr)
		return
	}

	client := NewClient(h.hub, conn, h.logger)
	h.hub.Register(client)

	// Use a dedicated context for the WebSocket connection lifecycle. The
	// request context is cancelled when ServeHTTP returns after the upgrade.
	ctx, cancel := context.WithCancel(context.Background())
	client.SetCancelFunc(cancel)

	go client.WritePump(ctx)
	client.ReadPump(ctx)
}
