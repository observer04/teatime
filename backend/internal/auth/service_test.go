package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/observer/teatime/internal/domain"
)

type fakeUsers struct {
	getByID func(id uuid.UUID) (*domain.User, error)
}

func (f *fakeUsers) GetByID(_ context.Context, id uuid.UUID) (*domain.User, error) {
	return f.getByID(id)
}
func (f *fakeUsers) CreateRefreshToken(context.Context, uuid.UUID, string, time.Time) (uuid.UUID, error) {
	return uuid.Nil, nil
}
func (f *fakeUsers) GetRefreshToken(context.Context, string) (*domain.RefreshToken, error) {
	return nil, domain.ErrTokenInvalid
}
func (f *fakeUsers) RevokeRefreshToken(context.Context, uuid.UUID) error  { return nil }
func (f *fakeUsers) RevokeAllUserTokens(context.Context, uuid.UUID) error { return nil }

func newTestService(t *testing.T, lookup func(uuid.UUID) (*domain.User, error)) (*Service, string, uuid.UUID) {
	t.Helper()
	tokens, err := NewTokenService("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	uid := uuid.New()
	token, _, err := tokens.GenerateAccessToken(uid, "alice")
	if err != nil {
		t.Fatal(err)
	}
	return NewService(&fakeUsers{getByID: lookup}, tokens), token, uid
}

func TestAccessTokenTTLIsShortLived(t *testing.T) {
	tokens, err := NewTokenService("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	if ttl := tokens.AccessTokenTTL(); ttl > time.Hour {
		t.Fatalf("access token TTL = %v, want <= 1h", ttl)
	}
}

func TestAuthenticateToken(t *testing.T) {
	t.Run("existing user", func(t *testing.T) {
		svc, token, uid := newTestService(t, func(id uuid.UUID) (*domain.User, error) {
			return &domain.User{ID: id}, nil
		})
		claims, err := svc.AuthenticateToken(context.Background(), token)
		if err != nil || claims.UserID != uid {
			t.Fatalf("got claims=%v err=%v", claims, err)
		}
	})

	t.Run("deleted user is rejected", func(t *testing.T) {
		svc, token, _ := newTestService(t, func(uuid.UUID) (*domain.User, error) {
			return nil, domain.ErrUserNotFound
		})
		if _, err := svc.AuthenticateToken(context.Background(), token); !errors.Is(err, domain.ErrUserNotFound) {
			t.Fatalf("err = %v, want ErrUserNotFound", err)
		}
	})

	t.Run("lookup failure is distinguishable", func(t *testing.T) {
		svc, token, _ := newTestService(t, func(uuid.UUID) (*domain.User, error) {
			return nil, errors.New("connection refused")
		})
		if _, err := svc.AuthenticateToken(context.Background(), token); !errors.Is(err, ErrUserLookup) {
			t.Fatalf("err = %v, want ErrUserLookup", err)
		}
	})

	t.Run("garbage token", func(t *testing.T) {
		svc, _, _ := newTestService(t, func(uuid.UUID) (*domain.User, error) {
			t.Fatal("user lookup must not run for an invalid token")
			return nil, nil
		})
		if _, err := svc.AuthenticateToken(context.Background(), "nope"); err == nil {
			t.Fatal("expected error")
		}
	})
}

func TestMiddlewareRejectsDeletedUser(t *testing.T) {
	cases := []struct {
		name   string
		lookup func(uuid.UUID) (*domain.User, error)
		want   int
	}{
		{"exists", func(id uuid.UUID) (*domain.User, error) { return &domain.User{ID: id}, nil }, http.StatusOK},
		{"deleted", func(uuid.UUID) (*domain.User, error) { return nil, domain.ErrUserNotFound }, http.StatusUnauthorized},
		{"db down", func(uuid.UUID) (*domain.User, error) { return nil, errors.New("boom") }, http.StatusServiceUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc, token, _ := newTestService(t, tc.lookup)
			h := Middleware(svc)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusOK)
			}))
			req := httptest.NewRequest(http.MethodGet, "/x", nil)
			req.Header.Set("Authorization", "Bearer "+token)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d", rec.Code, tc.want)
			}
		})
	}
}
