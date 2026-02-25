# TeaTime

TeaTime is a full-stack, real-time chat application featuring direct messaging, group conversations, file sharing, and WebRTC-based video calls. The backend is written in Go and the frontend in React.

## Features

- **Authentication**: JWT-based authentication with short-lived access tokens and long-lived refresh tokens stored in HttpOnly cookies. Google OAuth sign-in is supported as an optional feature.
- **Direct Messages**: Private 1-on-1 conversations.
- **Group Chat**: Create groups, add or remove members, and rename conversations.
- **Real-time Messaging**: WebSocket-based instant message delivery with cursor-paginated history.
- **Typing Indicators**: Ephemeral events showing when participants are composing a message.
- **File Sharing**: Presigned Cloudflare R2 upload/download URLs so files are transferred directly between the client and object storage without routing through the application server.
- **Video & Audio Calls**: WebRTC signaling via the WebSocket connection, supported by a self-hosted Coturn STUN/TURN server for reliable NAT traversal.
- **Message Management**: Star, delete, and full-text search across messages.
- **User Controls**: Profile updates, privacy preferences, user search, and the ability to block or unblock other users.
- **Interface-Driven PubSub**: A `pubsub.PubSub` interface decouples the message bus from the hub, allowing the in-memory implementation to be swapped for Redis Pub/Sub for horizontal scaling.
- **Swagger UI**: Interactive API documentation available at `/swagger/`.

## Architecture

### Backend (Go 1.24)

```
backend/
├── cmd/server/          # Application entrypoint
├── docs/                # Auto-generated Swagger documentation
├── internal/
│   ├── api/             # HTTP handlers
│   ├── auth/            # JWT issuing, validation, and middleware
│   ├── config/          # Environment-based configuration
│   ├── database/        # PostgreSQL repositories
│   ├── domain/          # Domain models and sentinel errors
│   ├── middleware/       # Rate limiting and shared HTTP middleware
│   ├── pubsub/          # Interface-driven pub/sub (in-memory & Redis)
│   ├── server/          # HTTP server setup and route registration
│   ├── storage/         # Cloudflare R2 client (presigned URLs)
│   ├── webrtc/          # WebRTC call manager (modular monolith)
│   └── websocket/       # WebSocket hub and message handlers
└── migrations/          # SQL migration files
```

### Frontend (React 18 + Vite)

```
frontend/
└── src/
    ├── components/      # React UI components
    ├── hooks/           # Custom React hooks (auth, WebSocket, etc.)
    ├── services/        # REST API and WebSocket clients
    └── lib/             # Shared utilities
```

## Quick Start

### Prerequisites

- Docker and Docker Compose
- Go 1.24+ (for local development without Docker)
- Node.js 20+ (for frontend development without Docker)

### Development

```bash
# Start all services (PostgreSQL, Backend, Frontend, Coturn)
make dev

# Start with backend hot-reload using Air (requires `dev` profile)
make dev-hot

# Tail all service logs
make logs

# Tail a specific service
make logs-backend
make logs-frontend

# Stop all services
make dev-down
```

### Service Endpoints

| Service           | URL                              |
| ----------------- | -------------------------------- |
| Frontend          | http://localhost:5173            |
| Backend API       | http://localhost:8080            |
| Swagger UI        | http://localhost:8080/swagger/   |
| Health check      | http://localhost:8080/healthz    |
| Readiness check   | http://localhost:8080/readyz     |

## API Reference

### Authentication

| Method | Endpoint                  | Auth | Description                            |
| ------ | ------------------------- | ---- | -------------------------------------- |
| POST   | `/auth/register`          |      | Create a new account                   |
| POST   | `/auth/login`             |      | Authenticate and receive tokens        |
| POST   | `/auth/refresh`           |      | Exchange refresh token for new tokens  |
| POST   | `/auth/logout`            |      | Revoke the refresh token               |
| GET    | `/auth/me`                | JWT  | Get the currently authenticated user   |
| GET    | `/auth/google`            |      | Initiate Google OAuth flow             |
| GET    | `/auth/google/callback`   |      | Google OAuth callback                  |
| POST   | `/auth/set-username`      | JWT  | Set username after OAuth registration  |

### Users

| Method | Endpoint                    | Auth | Description                          |
| ------ | --------------------------- | ---- | ------------------------------------ |
| GET    | `/users/search?q=`          |      | Search users by username             |
| GET    | `/users/{username}`         |      | Get a user's public profile          |
| GET    | `/users/me`                 | JWT  | Get your own profile                 |
| PUT    | `/users/me`                 | JWT  | Update display name and avatar       |
| PATCH  | `/users/me/preferences`     | JWT  | Update privacy preferences           |
| DELETE | `/users/me`                 | JWT  | Permanently delete your account      |

### Conversations

| Method | Endpoint                                  | Auth | Description                        |
| ------ | ----------------------------------------- | ---- | ---------------------------------- |
| GET    | `/conversations`                          | JWT  | List your conversations            |
| POST   | `/conversations`                          | JWT  | Create a DM or group conversation  |
| GET    | `/conversations/{id}`                     | JWT  | Get conversation details           |
| PATCH  | `/conversations/{id}`                     | JWT  | Update group title                 |
| POST   | `/conversations/{id}/members`             | JWT  | Add a member to a group            |
| DELETE | `/conversations/{id}/members/{userId}`    | JWT  | Remove a member from a group       |
| POST   | `/conversations/{id}/archive`             | JWT  | Archive a conversation             |
| POST   | `/conversations/{id}/unarchive`           | JWT  | Unarchive a conversation           |
| POST   | `/conversations/{id}/read`                | JWT  | Mark a conversation as read        |
| POST   | `/conversations/mark-all-read`            | JWT  | Mark all conversations as read     |

### Messages

| Method | Endpoint                               | Auth | Description                        |
| ------ | -------------------------------------- | ---- | ---------------------------------- |
| GET    | `/conversations/{id}/messages`         | JWT  | Retrieve paginated message history |
| POST   | `/conversations/{id}/messages`         | JWT  | Send a message                     |
| GET    | `/conversations/{id}/messages/search`  | JWT  | Search messages in a conversation  |
| GET    | `/messages/search`                     | JWT  | Search messages across all conversations |
| GET    | `/messages/starred`                    | JWT  | List your starred messages         |
| POST   | `/messages/{id}/star`                  | JWT  | Star a message                     |
| DELETE | `/messages/{id}/star`                  | JWT  | Unstar a message                   |
| DELETE | `/messages/{id}`                       | JWT  | Delete a message                   |

### File Uploads & Attachments

| Method | Endpoint                    | Auth | Description                                   |
| ------ | --------------------------- | ---- | --------------------------------------------- |
| POST   | `/uploads/init`             | JWT  | Request a presigned R2 upload URL             |
| POST   | `/uploads/complete`         | JWT  | Confirm a completed upload                    |
| GET    | `/attachments/{id}/url`     | JWT  | Get a presigned download URL for an attachment |

### Calls

| Method | Endpoint                 | Auth | Description                     |
| ------ | ------------------------ | ---- | ------------------------------- |
| GET    | `/calls`                 | JWT  | Get call history                |
| POST   | `/calls`                 | JWT  | Create a call log entry         |
| GET    | `/calls/missed/count`    | JWT  | Get count of missed calls       |
| GET    | `/calls/{id}`            | JWT  | Get a specific call             |
| PATCH  | `/calls/{id}`            | JWT  | Update a call's status          |

### User Blocks

| Method | Endpoint               | Auth | Description       |
| ------ | ---------------------- | ---- | ----------------- |
| POST   | `/blocks/{username}`   | JWT  | Block a user      |
| DELETE | `/blocks/{username}`   | JWT  | Unblock a user    |

### WebSocket

Connect to `GET /ws` with a valid JWT access token. After upgrading, send an `auth` event to authenticate the connection.

#### Client → Server Events

| Event              | Description                           |
| ------------------ | ------------------------------------- |
| `auth`             | Authenticate the WebSocket connection |
| `room.join`        | Join a conversation room              |
| `room.leave`       | Leave a conversation room             |
| `message.send`     | Send a message                        |
| `typing.start`     | Broadcast typing started              |
| `typing.stop`      | Broadcast typing stopped              |
| `call.join`        | Join a video/audio call               |
| `call.leave`       | Leave a video/audio call              |

#### Server → Client Events

| Event           | Description                              |
| --------------- | ---------------------------------------- |
| `auth.success`  | Connection authenticated successfully    |
| `message.new`   | A new message was delivered to the room  |
| `typing`        | A participant's typing status changed    |
| `call.config`   | ICE server configuration for WebRTC     |

## Configuration

All configuration is supplied via environment variables. Copy the `docker-compose.yml` environment block as a reference and create a `.env` file for local overrides.

| Variable              | Default                          | Description                                      |
| --------------------- | -------------------------------- | ------------------------------------------------ |
| `SERVER_ADDR`         | `0.0.0.0:8080`                   | Address and port the HTTP server listens on      |
| `APP_ENV`             | `development`                    | Runtime environment (`development`/`production`) |
| `DATABASE_URL`        | *(required)*                     | PostgreSQL connection string                     |
| `JWT_SIGNING_KEY`     | *(required)*                     | Secret key for signing JWTs (minimum 32 chars)   |
| `APP_BASE_URL`        | `http://localhost:5173`          | Public URL of the frontend application           |
| `API_BASE_URL`        | `http://localhost:8080`          | Public URL of the backend API                    |
| `PUBSUB_TYPE`         | `memory`                         | Message bus type: `memory` or `redis`            |
| `REDIS_URL`           | `redis://redis:6379`             | Redis connection URL (required when using Redis) |
| `ICE_STUN_URLS`       | `stun:stun.l.google.com:19302`   | Comma-separated list of STUN server URLs         |
| `ICE_TURN_URLS`       |                                  | Comma-separated list of TURN server URLs         |
| `TURN_USERNAME`       |                                  | TURN server credential username                  |
| `TURN_PASSWORD`       |                                  | TURN server credential password                  |
| `R2_ACCOUNT_ID`       |                                  | Cloudflare account ID for R2 storage             |
| `R2_ACCESS_KEY_ID`    |                                  | R2 access key ID                                 |
| `R2_SECRET_ACCESS_KEY`|                                  | R2 secret access key                             |
| `R2_BUCKET`           | `teatime`                        | R2 bucket name                                   |
| `GOOGLE_CLIENT_ID`    |                                  | Google OAuth client ID (enables OAuth when set)  |
| `GOOGLE_CLIENT_SECRET`|                                  | Google OAuth client secret                       |
| `GOOGLE_REDIRECT_URL` | `{API_BASE_URL}/auth/google/callback` | Google OAuth redirect URI                   |
| `OAUTH_ENABLED`       | `false`                          | Feature flag to enable the OAuth sign-in flow    |

## Development Commands

```bash
make dev              # Start all services
make dev-hot          # Start with Air hot-reload for the backend
make dev-prod         # Start with a production build
make dev-down         # Stop all services
make build            # Build the backend Docker image
make build-local      # Build the backend binary locally (./backend/bin/server)
make test             # Run all unit tests with race detection
make test-short       # Run tests, skipping slow ones
make test-integration # Run integration tests (requires a running PostgreSQL instance)
make lint             # Check formatting with go vet and gofmt
make lint-fix         # Auto-format source files with gofmt
make lint-full        # Run golangci-lint (requires golangci-lint installed)
make logs             # Tail all service logs
make logs-backend     # Tail backend logs only
make logs-frontend    # Tail frontend logs only
make db-shell         # Open a psql shell inside the running PostgreSQL container
make health           # Ping the /healthz endpoint
make clean            # Remove containers, volumes, and local build artifacts
```

## Deployment

### Oracle Cloud Free Tier

1. Provision an ARM Ampere VM (4 OCPU, 24 GB RAM — available on the free tier).
2. Configure DNS records: `yourdomain.com`, `api.yourdomain.com`, and optionally `calls.yourdomain.com`.
3. Open firewall ports: `80`, `443` (TCP) and the WebRTC UDP media range (`49152–49200`).
4. Use [Caddy](https://caddyserver.com/) for automatic TLS — see [infra/Caddyfile](infra/Caddyfile).
5. Deploy with `docker-compose.prod.yml` or register as a systemd service.

See the [infra/](infra/) directory for the Coturn TURN server configuration and deployment helper scripts.

## Design Decisions

### Modular Monolith

The WebRTC call manager runs in the same process as the API server. This shares the authentication context with the rest of the application and eliminates the need to operate a separate signaling service, while still allowing extraction into a dedicated service later if needed.

### Interface-Driven PubSub

The `pubsub.PubSub` interface decouples message fan-out from any specific transport:

- **Development**: An in-memory map-based implementation suitable for a single instance.
- **Production**: Redis Pub/Sub, enabling multiple backend instances to broadcast messages to all connected WebSocket clients.

Switch between implementations by setting `PUBSUB_TYPE=redis` and providing a valid `REDIS_URL`.

### Presigned File Uploads

File transfers bypass the application server entirely. The backend generates a short-lived presigned PUT URL pointing directly to Cloudflare R2; the client uploads the file directly to object storage and then calls `/uploads/complete` to confirm.

### Self-Hosted TURN (Coturn)

Oracle Cloud's networking requires a TURN relay for WebRTC to function across diverse NAT configurations. Coturn runs as a Docker service alongside the application stack.

## License

MIT
