package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/observer/teatime/internal/config"
)

func TestCORSMiddlewareAllowsConfiguredOriginAndPatch(t *testing.T) {
	cfg := &config.Config{
		Env:        "production",
		AppBaseURL: "https://teatime.omm.engineer/",
	}

	handler := corsMiddleware(cfg)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("preflight must not reach the application handler")
	}))

	req := httptest.NewRequest(http.MethodOptions, "/users/me/preferences", nil)
	req.Header.Set("Origin", "https://teatime.omm.engineer")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, req)

	if response.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", response.Code)
	}
	if got := response.Header().Get("Access-Control-Allow-Origin"); got != "https://teatime.omm.engineer" {
		t.Fatalf("unexpected allowed origin %q", got)
	}
	if got := response.Header().Get("Access-Control-Allow-Methods"); got != "GET, POST, PUT, PATCH, DELETE, OPTIONS" {
		t.Fatalf("PATCH missing from allowed methods: %q", got)
	}
}

func TestCORSMiddlewareRejectsUnknownProductionOrigin(t *testing.T) {
	cfg := &config.Config{
		Env:        "production",
		AppBaseURL: "https://teatime.omm.engineer",
	}

	handler := corsMiddleware(cfg)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("rejected preflight must not reach the application handler")
	}))

	req := httptest.NewRequest(http.MethodOptions, "/users/me", nil)
	req.Header.Set("Origin", "https://attacker.example")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, req)

	if response.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", response.Code)
	}
	if got := response.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("unexpected CORS grant for rejected origin: %q", got)
	}
}

func TestCORSMiddlewareReflectsDevelopmentOrigin(t *testing.T) {
	cfg := &config.Config{Env: "development"}

	handler := corsMiddleware(cfg)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	req.Header.Set("Origin", "http://192.168.1.10:5173")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, req)

	if got := response.Header().Get("Access-Control-Allow-Origin"); got != "http://192.168.1.10:5173" {
		t.Fatalf("development origin was not reflected: %q", got)
	}
}
