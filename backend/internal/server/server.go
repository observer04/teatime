package server

import (
	"log/slog"
	"net/http"
	"time"

	httpSwagger "github.com/swaggo/http-swagger/v2"

	_ "github.com/observer/teatime/docs" // Import generated docs

	"github.com/observer/teatime/internal/api"
	"github.com/observer/teatime/internal/auth"
	"github.com/observer/teatime/internal/config"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/storage"
	"github.com/observer/teatime/internal/websocket"
)

// Dependencies holds all service dependencies for the server.
type Dependencies struct {
	DB             *database.DB
	UserRepo       *database.UserRepository
	ConvRepo       *database.ConversationRepository
	CallRepo       *database.CallRepository
	AttachmentRepo *database.AttachmentRepository
	DeviceRepo     *database.DeviceRepository
	R2Storage      *storage.R2Storage
	AuthService    *auth.Service
	AuthHandler    *api.AuthHandler
	UserHandler    *api.UserHandler
	DeviceHandler  *api.DeviceHandler
	ConvHandler    *api.ConversationHandler
	CallHandler    *api.CallHandler
	UploadHandler  *api.UploadHandler
	OAuthHandler   *api.OAuthHandlers
	WSHandler      *websocket.Handler
	StaticDir      string
	Logger         *slog.Logger
}

// New creates an HTTP server with all routes configured.
func New(cfg *config.Config, deps *Dependencies) *http.Server {
	mux := http.NewServeMux()
	registerRoutes(mux, cfg, deps)

	handler := chainMiddleware(mux,
		requestIDMiddleware,
		corsMiddleware(cfg),
		loggingMiddleware(deps.Logger),
		recoverMiddleware(deps.Logger),
	)

	return &http.Server{
		Addr:         cfg.ServerAddr,
		Handler:      handler,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 15 * time.Second,
		IdleTimeout:  60 * time.Second,
	}
}

func registerRoutes(mux *http.ServeMux, cfg *config.Config, deps *Dependencies) {
	mux.HandleFunc("GET /swagger/", httpSwagger.WrapHandler)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := deps.DB.Health(r.Context()); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"status":"not ready","error":"database unavailable"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	})

	mux.HandleFunc("POST /auth/refresh", deps.AuthHandler.Refresh)
	mux.HandleFunc("POST /auth/logout", deps.AuthHandler.Logout)

	authMiddleware := auth.Middleware(deps.AuthService)

	if deps.OAuthHandler != nil {
		mux.HandleFunc("GET /auth/google", deps.OAuthHandler.HandleGoogleAuth)
		mux.HandleFunc("GET /auth/google/callback", deps.OAuthHandler.HandleGoogleCallback)
		mux.Handle("POST /auth/set-username", authMiddleware(http.HandlerFunc(deps.OAuthHandler.HandleSetUsername)))
	}

	mux.Handle("GET /auth/me", authMiddleware(http.HandlerFunc(deps.AuthHandler.Me)))

	mux.Handle("GET /users/search", authMiddleware(http.HandlerFunc(deps.UserHandler.Search)))
	mux.Handle("GET /users/{username}", authMiddleware(http.HandlerFunc(deps.UserHandler.GetByUsername)))
	mux.Handle("GET /users/me", authMiddleware(http.HandlerFunc(deps.UserHandler.GetMe)))
	mux.Handle("PUT /users/me", authMiddleware(http.HandlerFunc(deps.UserHandler.UpdateProfile)))
	mux.Handle("PATCH /users/me/preferences", authMiddleware(http.HandlerFunc(deps.UserHandler.UpdatePreferences)))
	mux.Handle("DELETE /users/me", authMiddleware(http.HandlerFunc(deps.UserHandler.DeleteAccount)))

	// E2EE device public-key directory. Every route is authenticated: public
	// keys are shareable, but the directory should not be an anonymous user
	// enumeration API.
	if deps.DeviceHandler != nil {
		mux.Handle("POST /devices", authMiddleware(http.HandlerFunc(deps.DeviceHandler.Register)))
		mux.Handle("GET /devices", authMiddleware(http.HandlerFunc(deps.DeviceHandler.ListMine)))
		mux.Handle("GET /devices/{id}", authMiddleware(http.HandlerFunc(deps.DeviceHandler.Get)))
		mux.Handle("DELETE /devices/{id}", authMiddleware(http.HandlerFunc(deps.DeviceHandler.Revoke)))
		mux.Handle("GET /users/{id}/devices", authMiddleware(http.HandlerFunc(deps.DeviceHandler.ListUser)))
	}

	mux.Handle("POST /conversations", authMiddleware(http.HandlerFunc(deps.ConvHandler.CreateConversation)))
	mux.Handle("GET /conversations", authMiddleware(http.HandlerFunc(deps.ConvHandler.ListConversations)))
	mux.Handle("GET /conversations/{id}", authMiddleware(http.HandlerFunc(deps.ConvHandler.GetConversation)))
	mux.Handle("PATCH /conversations/{id}", authMiddleware(http.HandlerFunc(deps.ConvHandler.UpdateConversation)))
	mux.Handle("POST /conversations/{id}/members", authMiddleware(http.HandlerFunc(deps.ConvHandler.AddMember)))
	mux.Handle("DELETE /conversations/{id}/members/{userId}", authMiddleware(http.HandlerFunc(deps.ConvHandler.RemoveMember)))
	mux.Handle("PATCH /conversations/{id}/members/{userId}", authMiddleware(http.HandlerFunc(deps.ConvHandler.UpdateMemberRole)))
	mux.Handle("POST /conversations/{id}/archive", authMiddleware(http.HandlerFunc(deps.ConvHandler.ArchiveConversation)))
	mux.Handle("POST /conversations/{id}/unarchive", authMiddleware(http.HandlerFunc(deps.ConvHandler.UnarchiveConversation)))
	mux.Handle("POST /conversations/{id}/read", authMiddleware(http.HandlerFunc(deps.ConvHandler.MarkConversationRead)))
	mux.Handle("POST /conversations/mark-all-read", authMiddleware(http.HandlerFunc(deps.ConvHandler.MarkAllConversationsRead)))

	mux.Handle("GET /conversations/{id}/messages", authMiddleware(http.HandlerFunc(deps.ConvHandler.GetMessages)))
	mux.Handle("POST /conversations/{id}/messages", authMiddleware(http.HandlerFunc(deps.ConvHandler.SendMessage)))
	mux.Handle("GET /conversations/{id}/messages/search", authMiddleware(http.HandlerFunc(deps.ConvHandler.SearchMessages)))

	mux.Handle("GET /messages/starred", authMiddleware(http.HandlerFunc(deps.ConvHandler.GetStarredMessages)))
	mux.Handle("GET /messages/search", authMiddleware(http.HandlerFunc(deps.ConvHandler.SearchAllMessages)))
	mux.Handle("POST /messages/{id}/star", authMiddleware(http.HandlerFunc(deps.ConvHandler.StarMessage)))
	mux.Handle("DELETE /messages/{id}/star", authMiddleware(http.HandlerFunc(deps.ConvHandler.UnstarMessage)))
	mux.Handle("DELETE /messages/{id}", authMiddleware(http.HandlerFunc(deps.ConvHandler.DeleteMessage)))

	mux.Handle("POST /blocks/{username}", authMiddleware(http.HandlerFunc(deps.ConvHandler.BlockUser)))
	mux.Handle("DELETE /blocks/{username}", authMiddleware(http.HandlerFunc(deps.ConvHandler.UnblockUser)))

	if deps.CallHandler != nil {
		mux.Handle("GET /calls", authMiddleware(http.HandlerFunc(deps.CallHandler.GetCallHistory)))
		mux.Handle("GET /calls/missed/count", authMiddleware(http.HandlerFunc(deps.CallHandler.GetMissedCallCount)))
		mux.Handle("GET /calls/{id}", authMiddleware(http.HandlerFunc(deps.CallHandler.GetCall)))
		mux.Handle("POST /calls", authMiddleware(http.HandlerFunc(deps.CallHandler.CreateCall)))
		mux.Handle("PATCH /calls/{id}", authMiddleware(http.HandlerFunc(deps.CallHandler.UpdateCall)))
	}

	if deps.UploadHandler != nil {
		mux.Handle("POST /uploads/init", authMiddleware(http.HandlerFunc(deps.UploadHandler.InitUpload)))
		mux.Handle("POST /uploads/complete", authMiddleware(http.HandlerFunc(deps.UploadHandler.CompleteUpload)))
		mux.Handle("GET /attachments/{id}/url", authMiddleware(http.HandlerFunc(deps.UploadHandler.GetAttachmentURL)))
	}

	mux.Handle("GET /ws", deps.WSHandler)

	staticFS := http.FileServer(http.Dir(deps.StaticDir))
	mux.Handle("GET /", staticFS)
}
