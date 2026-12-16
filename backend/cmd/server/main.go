package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/observer/teatime/internal/api"
	"github.com/observer/teatime/internal/auth"
	"github.com/observer/teatime/internal/config"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/pubsub"
	"github.com/observer/teatime/internal/server"
	"github.com/observer/teatime/internal/storage"
	"github.com/observer/teatime/internal/webrtc"
	"github.com/observer/teatime/internal/websocket"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	slog.SetDefault(logger)

	cfg, err := config.Load()
	if err != nil {
		slog.Error("failed to load config", "error", err)
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	db, err := database.New(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.Error("failed to connect to database", "error", err)
		os.Exit(1)
	}
	defer db.Close()
	slog.Info("connected to database")

	if err := database.EnsureSchema(ctx, db, "migrations"); err != nil {
		slog.Error("failed to ensure database schema", "error", err)
		os.Exit(1)
	}

	userRepo := database.NewUserRepository(db)
	convRepo := database.NewConversationRepository(db)
	callRepo := database.NewCallRepository(db)
	attachmentRepo := database.NewAttachmentRepository(db.Pool)
	deviceRepo := database.NewDeviceRepository(db)

	jwtKey := cfg.JWTSigningKey
	if jwtKey == "" {
		if cfg.IsDevelopment() {
			jwtKey = "dev-signing-key-do-not-use-in-production!!"
			slog.Warn("using default JWT signing key - DO NOT USE IN PRODUCTION")
		} else {
			slog.Error("JWT_SIGNING_KEY is required in production")
			os.Exit(1)
		}
	}

	tokenService, err := auth.NewTokenService(jwtKey)
	if err != nil {
		slog.Error("failed to create token service", "error", err)
		os.Exit(1)
	}

	authService := auth.NewService(userRepo, tokenService)

	var oauthService *auth.OAuthService
	var oauthHandler *api.OAuthHandlers
	if cfg.OAuthEnabled {
		oauthService = auth.NewOAuthService(
			cfg.GoogleClientID,
			cfg.GoogleClientSecret,
			cfg.GoogleRedirectURL,
		)
		oauthHandler = api.NewOAuthHandlers(oauthService, authService, userRepo, cfg.AppBaseURL)
		slog.Info("Google OAuth enabled", "redirect_url", cfg.GoogleRedirectURL)
	} else {
		slog.Info("Google OAuth not configured - OAuth login disabled")
	}

	var r2Storage *storage.R2Storage
	var uploadHandler *api.UploadHandler
	if cfg.R2AccountID != "" && cfg.R2AccessKeyID != "" && cfg.R2SecretAccessKey != "" && cfg.R2Bucket != "" {
		r2Storage, err = storage.NewR2Storage(cfg.R2AccountID, cfg.R2AccessKeyID, cfg.R2SecretAccessKey, cfg.R2Bucket)
		if err != nil {
			slog.Error("failed to initialize R2 storage", "error", err)
			os.Exit(1)
		}
		uploadHandler = api.NewUploadHandler(attachmentRepo, convRepo, r2Storage, cfg.MaxUploadBytes, cfg.R2Bucket)
		slog.Info("R2 storage initialized", "bucket", cfg.R2Bucket)
	} else {
		slog.Warn("R2 storage not configured - file uploads disabled")
	}

	var ps pubsub.PubSub
	if cfg.PubSubType == "redis" && cfg.RedisURL != "" {
		redisPubSub, err := pubsub.NewRedisPubSub(cfg.RedisURL)
		if err != nil {
			slog.Error("failed to connect to Redis for PubSub", "error", err)
			os.Exit(1)
		}
		ps = redisPubSub
		slog.Info("using Redis PubSub for horizontal scaling")
	} else {
		ps = pubsub.NewMemoryPubSub()
		slog.Info("using in-memory PubSub (single instance mode)")
	}
	defer func() { _ = ps.Close() }()

	broadcaster := websocket.NewPubSubBroadcaster(ps)

	authHandler := api.NewAuthHandler(authService, logger)
	userHandler := api.NewUserHandler(userRepo, logger)
	deviceHandler := api.NewDeviceHandler(deviceRepo, logger)
	convHandler := api.NewConversationHandler(convRepo, userRepo, broadcaster, logger)
	apiCallHandler := api.NewCallHandler(callRepo, convRepo, logger)

	webrtcConfig := &webrtc.Config{
		STUNURLs:          cfg.ICESTUNURLs,
		TURNURLs:          cfg.ICETURNURLs,
		TURNAuthSecret:    cfg.TURNAuthSecret,
		TURNCredentialTTL: cfg.TURNCredentialTTL,
	}
	if len(cfg.ICETURNURLs) > 0 && cfg.TURNAuthSecret == "" {
		slog.Warn("ICE_TURN_URLS is set but TURN_AUTH_SECRET is empty: clients will not receive TURN credentials")
	}
	webrtcManager := webrtc.NewManager(webrtcConfig, ps, logger)
	callHandler := webrtc.NewCallHandler(webrtcManager, convRepo, callRepo, ps, logger)

	sfuConfig := &webrtc.SFUConfig{
		ICEServers: webrtcConfig.GetPionICEServers(),
		PublicIP:   cfg.SFUPublicIP,
		UDPPort:    cfg.SFUUDPPort,
	}
	sfu := webrtc.NewSFU(sfuConfig, ps, logger)
	if err := sfu.StartUDPMux(); err != nil {
		slog.Error("failed to open SFU UDP port", "error", err)
		os.Exit(1)
	}
	sfuHandler := webrtc.NewSFUHandler(sfu, webrtcManager, convRepo, callRepo, ps, logger)

	wsHub := websocket.NewHub(authService, convRepo, userRepo, attachmentRepo, ps, logger)
	wsHub.SetCallHandler(callHandler)
	wsHub.SetSFUHandler(sfuHandler)
	go wsHub.Run(context.Background())
	wsHandler := websocket.NewHandler(wsHub, logger)

	staticDir := "../frontend"
	if cfg.StaticDir != "" {
		staticDir = cfg.StaticDir
	}

	deps := &server.Dependencies{
		DB:             db,
		UserRepo:       userRepo,
		ConvRepo:       convRepo,
		CallRepo:       callRepo,
		AttachmentRepo: attachmentRepo,
		DeviceRepo:     deviceRepo,
		R2Storage:      r2Storage,
		AuthService:    authService,
		AuthHandler:    authHandler,
		UserHandler:    userHandler,
		DeviceHandler:  deviceHandler,
		ConvHandler:    convHandler,
		CallHandler:    apiCallHandler,
		UploadHandler:  uploadHandler,
		OAuthHandler:   oauthHandler,
		WSHandler:      wsHandler,
		StaticDir:      staticDir,
		Logger:         logger,
	}

	srv := server.New(cfg, deps)

	shutdownCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		slog.Info("starting server", "addr", cfg.ServerAddr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("server error", "error", err)
			os.Exit(1)
		}
	}()

	<-shutdownCtx.Done()
	slog.Info("shutting down gracefully...")

	timeoutCtx, timeoutCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer timeoutCancel()

	_ = sfu.Close()
	if err := srv.Shutdown(timeoutCtx); err != nil {
		slog.Error("forced shutdown", "error", err)
	}

	slog.Info("server stopped")
}
