package api

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/observer/teatime/internal/auth"
)

func TestShortState(t *testing.T) {
	for in, want := range map[string]string{
		"":                "",
		"abc":             "abc",
		"12345678":        "12345678",
		"123456789abcdef": "12345678...",
	} {
		if got := shortState(in); got != want {
			t.Errorf("shortState(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestGoogleCallbackRejectsMissingOrShortState(t *testing.T) {
	h := &OAuthHandlers{
		oauthService: auth.NewOAuthService("id", "secret", "http://localhost/cb"),
		appBaseURL:   "http://app.test",
		logger:       slog.Default(),
	}
	for _, query := range []string{"", "?state=abc", "?state=" + strings.Repeat("x", 40)} {
		req := httptest.NewRequest(http.MethodGet, "/auth/google/callback"+query, nil)
		rec := httptest.NewRecorder()
		h.HandleGoogleCallback(rec, req)
		if rec.Code != http.StatusTemporaryRedirect {
			t.Fatalf("query %q: status = %d", query, rec.Code)
		}
		if loc := rec.Header().Get("Location"); !strings.Contains(loc, "oauth_error=") {
			t.Fatalf("query %q: Location = %q, want oauth_error", query, loc)
		}
	}
}
