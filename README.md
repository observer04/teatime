# 🍵 TeaTime

TeaTime is a full-stack, production-grade real-time chat application featuring direct messaging, group conversations, file sharing, and WebRTC-based video calls. The backend is written in Go and the frontend in React.

## Features

- **Authentication**: Google OAuth sign-in with JWT access tokens and refresh tokens stored in HttpOnly cookies.
- **Direct Messages**: Private 1-on-1 conversations.
- **Group Chat**: Create groups, add or remove members, rename, and archive conversations.
- **Real-time Messaging**: WebSocket-based instant message delivery with cursor-paginated history and optimistic UI support.
- **Typing Indicators**: Ephemeral events showing when participants are composing a message.
- **Message Receipts**: Delivered and read status tracking per message.
- **File Sharing**: Presigned Cloudflare R2 upload/download URLs so files are transferred directly between the client and object storage without routing through the application server.
- **Video & Audio Calls**: WebRTC signaling supported by a self-hosted Coturn STUN/TURN server for reliable NAT traversal.
- **Message Management**: Star, delete, and full-text search across messages.
- **User Controls**: Profile updates, privacy preferences, user search, and the ability to block or unblock other users.
- **Interface-Driven PubSub**: A `pubsub.PubSub` interface decouples the message bus from the hub, allowing the in-memory implementation to be swapped for Redis Pub/Sub for horizontal scaling.
- **API Documentation**: Interactive Swagger UI available at `/swagger/`.

## Architecture

TeaTime is structured as a **modular monolith** — a single deployable binary with strict internal package boundaries, designed to be split into microservices if needed.

### Backend (Go 1.24)

```
backend/
├── cmd/server/          # Application entrypoint
├── docs/                # Auto-generated Swagger/OpenAPI documentation
├── internal/
│   ├── api/             # HTTP handlers (auth, users, conversations, uploads, calls, OAuth)
│   ├── auth/            # JWT issuance/validation, middleware, and OAuth service
│   ├── config/          # Environment-based configuration
│   ├── database/        # PostgreSQL repositories
│   ├── domain/          # Domain models and sentinel errors
│   ├── middleware/       # Rate limiting and shared HTTP middleware
│   ├── pubsub/          # Interface-driven pub/sub (in-memory & Redis implementations)
│   ├── server/          # HTTP server setup and route registration
│   ├── storage/         # Cloudflare R2 client (presigned PUT/GET URLs)
│   ├── webrtc/          # WebRTC call signaling manager
│   └── websocket/       # WebSocket hub, client lifecycle, and event protocol
└── migrations/          # SQL migration files
```

### Frontend (React 18 + Vite)

```
frontend/
└── src/
    ├── components/      # React UI components (glassmorphism design)
    ├── hooks/           # Custom React hooks (auth, WebSocket, WebRTC)
    ├── services/        # REST API and WebSocket client utilities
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

# Start with backend hot-reload using Air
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

The REST API is organized around the following resources. Full interactive documentation — including request/response schemas and a built-in test client — is available at [`/swagger/`](http://localhost:8080/swagger/) when the server is running.

| Resource              | Base path                        | Description                                                    |
| --------------------- | -------------------------------- | -------------------------------------------------------------- |
| Authentication        | `/auth/`                         | Google OAuth, username setup, token refresh, and logout        |
| Users                 | `/users/`                        | Profile management, user search, account deletion              |
| Conversations         | `/conversations/`                | DMs and group chats — create, update, archive, manage members  |
| Messages              | `/conversations/{id}/messages`   | Send, paginate, search, star, and delete messages              |
| File Uploads          | `/uploads/`, `/attachments/`     | Presigned R2 upload URLs and attachment download               |
| Calls                 | `/calls/`                        | Call history and missed call tracking                          |
| User Blocks           | `/blocks/`                       | Block and unblock users                                        |
| WebSocket             | `/ws`                            | Real-time event stream (see protocol below)                    |

### Authentication Endpoints

| Method | Endpoint                | Description                |
| ------ | ----------------------- | -------------------------- |
| GET    | `/auth/google`          | Start Google sign-in       |
| GET    | `/auth/google/callback` | Complete Google sign-in    |
| POST   | `/auth/set-username`    | Set username after sign-in |
| POST   | `/auth/refresh`         | Refresh token              |
| POST   | `/auth/logout`          | Logout                     |

## WebSocket Protocol

Connect to `GET /ws` and send an `auth` event immediately after the connection is established.

### Client → Server Events

| Event           | Description                                              |
| --------------- | -------------------------------------------------------- |
| `auth`          | Authenticate the connection with a JWT access token      |
| `room.join`     | Subscribe to a conversation room                         |
| `room.leave`    | Unsubscribe from a conversation room                     |
| `message.send`  | Send a message (supports attachment IDs and temp IDs)    |
| `typing.start`  | Broadcast that you have started typing                   |
| `typing.stop`   | Broadcast that you have stopped typing                   |
| `receipt.read`  | Mark a message as read                                   |

### Server → Client Events

| Event                | Description                                          |
| -------------------- | ---------------------------------------------------- |
| `auth.success`       | Connection authenticated successfully                |
| `error`              | Error response with a code and message               |
| `message.new`        | A new message was delivered to the room              |
| `message.deleted`    | A message was removed from the room                  |
| `typing`             | A participant's typing status changed                |
| `receipt.updated`    | A message receipt status changed (delivered or read) |
| `presence`           | A user's online/offline status changed               |
| `room.member_joined` | A new member was added to a group                    |
| `room.member_left`   | A member left or was removed from a group            |
| `room.updated`       | Conversation metadata changed (e.g., title)          |

## Configuration

All configuration is supplied via environment variables. Copy the `docker-compose.yml` environment block as a reference and create a `.env` file for local overrides.

| Variable               | Default                               | Description                                      |
| ---------------------- | ------------------------------------- | ------------------------------------------------ |
| `SERVER_ADDR`          | `0.0.0.0:8080`                        | Address and port the HTTP server listens on      |
| `APP_ENV`              | `development`                         | Runtime environment (`development`/`production`) |
| `DATABASE_URL`         | *(required)*                          | PostgreSQL connection string                     |
| `JWT_SIGNING_KEY`      | *(required)*                          | Secret key for signing JWTs (min 32 chars)       |
| `APP_BASE_URL`         | `http://localhost:5173`               | Public URL of the frontend application           |
| `API_BASE_URL`         | `http://localhost:8080`               | Public URL of the backend API                    |
| `PUBSUB_TYPE`          | `memory`                              | Message bus type: `memory` or `redis`            |
| `REDIS_URL`            | `redis://redis:6379`                  | Redis connection URL (required when using Redis) |
| `ICE_STUN_URLS`        | `stun:stun.l.google.com:19302`        | Comma-separated list of STUN server URLs         |
| `ICE_TURN_URLS`        |                                       | Comma-separated list of TURN server URLs         |
| `TURN_AUTH_SECRET`     |                                       | coturn `static-auth-secret`; per-user TURN credentials are minted from it |
| `TURN_CREDENTIAL_TTL`  | `6h`                                  | Lifetime of minted TURN credentials              |
| `SFU_PUBLIC_IP`        |                                       | Public IP advertised in SFU ICE candidates (1:1 NAT hosts) |
| `SFU_UDP_PORT`         |                                       | Single UDP port shared by all SFU peer connections |
| `R2_ACCOUNT_ID`        |                                       | Cloudflare account ID for R2 storage             |
| `R2_ACCESS_KEY_ID`     |                                       | R2 access key ID                                 |
| `R2_SECRET_ACCESS_KEY` |                                       | R2 secret access key                             |
| `R2_BUCKET`            | `teatime`                             | R2 bucket name                                   |
| `GOOGLE_CLIENT_ID`     |                                       | Google OAuth client ID (enables OAuth when set)  |
| `GOOGLE_CLIENT_SECRET` |                                       | Google OAuth client secret                       |
| `GOOGLE_REDIRECT_URL`  | `{API_BASE_URL}/auth/google/callback` | Google OAuth redirect URI                        |

## Development Commands

```bash
make dev        # Start all services (Postgres, Backend, Frontend, Coturn)
make dev-hot    # Start with hot-reload for the backend (uses Air)
make dev-down   # Stop all services
make test       # Run unit tests with race detection
make lint       # Check formatting (go vet + gofmt)
make clean      # Remove containers, volumes, and build artifacts
```

Run `make help` for the full list of available targets.

## Deployment

The application is deployed to **Google Cloud (Compute Engine)** via **GitHub Actions** and is live at [teatime.omm.engineer](https://teatime.omm.engineer).

The CI/CD pipeline builds and pushes a Docker image on every push to `main`, then deploys to the GCP VM (authenticating with Workload Identity Federation, starting the VM if it is stopped). See [DEPLOY.md](DEPLOY.md) for details. Caddy handles TLS termination and reverse-proxies both the API and the frontend.

See the [infra/](infra/) directory for the Coturn TURN server configuration and Caddyfile templates.

## Design Decisions

### Modular Monolith

All subsystems (API, WebSocket hub, WebRTC signaling) run in a single binary with strict internal package interfaces. This simplifies deployment on a single VM while keeping the codebase structured for a future microservices split.

### Interface-Driven PubSub

The `pubsub.PubSub` interface decouples message fan-out from any specific transport:

- **Development**: An in-memory map-based implementation suitable for a single instance.
- **Production**: Redis Pub/Sub, enabling multiple backend instances to broadcast messages to all connected WebSocket clients.

Switch between implementations by setting `PUBSUB_TYPE=redis` and providing a valid `REDIS_URL`.

### JWT Token Rotation

Refresh tokens are stored hashed in PostgreSQL and rotated on every use. Reuse of a previously issued refresh token immediately revokes the entire token family, preventing replay attacks without requiring a session store.

### Direct-to-Cloud File Uploads

File transfers bypass the application server entirely. The backend generates a short-lived presigned PUT URL pointing directly to Cloudflare R2; the client uploads the file to object storage and then calls `/uploads/complete` to confirm.

### Self-Hosted TURN (Coturn)

WebRTC requires a TURN relay to function reliably across diverse NAT configurations. Coturn runs as a Docker service alongside the application stack and is included in both the development and production Compose files.

## License

MIT
