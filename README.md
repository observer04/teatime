# TeaTime

TeaTime is a realtime chat, calling and screen-sharing web app. It has a WhatsApp-style interface for direct messages and groups, 1:1 and group video calls with screen sharing, file and voice-note sharing, and end-to-end encryption for direct messages. The backend is written in Go and the frontend in React. It runs on a single Google Cloud VM behind a Cloudflare Worker, and it is live at [teatime.omm.engineer](https://teatime.omm.engineer).

## Features

- **Sign-in**: Google OAuth only, with short-lived JWT access tokens (1 hour) and rotating refresh tokens in `HttpOnly` cookies.
- **Messaging**: direct messages and group chats over WebSocket with optimistic sending, typing indicators, delivered and read receipts, unread counts, message search, starred messages and message deletion.
- **Groups**: titles and descriptions, admin and member roles, adding and removing members, promoting and demoting admins, and leaving a group.
- **Chat management**: archive and unarchive, block and unblock, per-device mute, and a ⋮ menu with Group info or Contact info drawers.
- **Attachments**: images, video, audio, documents and recorded voice notes, uploaded straight to Cloudflare R2 with presigned URLs and verified on completion.
- **Calls**: 1:1 calls are peer to peer with perfect negotiation, and group calls go through a pion SFU. Call history and missed calls are kept.
- **Call layouts**: grid, presentation with a filmstrip, pin and spotlight, a 1:1 picture-in-picture view and an active-speaker ring.
- **Screen sharing**: desktop browsers can share a screen in any call through `replaceTrack`, capped at 1080p and 15 fps.
- **NAT traversal**: self-hosted coturn with time-limited credentials minted per user.
- **End-to-end encryption**: direct messages and their attachments are encrypted in the browser. Group messages are not end-to-end encrypted. See [docs/e2ee-v1.md](docs/e2ee-v1.md).

## Tech stack

| Area | Technology |
| ---- | ---------- |
| Backend | Go 1.24, standard library `net/http`, `gorilla/websocket`, `pgx`, `golang-jwt`, `golang.org/x/oauth2`, `swaggo` for the OpenAPI docs |
| Realtime media | `pion/webrtc` v3 (SFU), browser WebRTC, coturn 4.6 |
| Frontend | React 19, Vite 7, Tailwind CSS 3, Radix UI primitives, lucide icons, Web Crypto for E2EE |
| Database | PostgreSQL 16 with SQL migrations applied at backend startup |
| Pub/sub | In-memory by default, Redis 7 as an optional profile |
| Object storage | Cloudflare R2 over the S3 API (AWS SDK v2) |
| Edge and proxy | Cloudflare Worker, Caddy 2 (TLS with Let's Encrypt), nginx for static files |
| Hosting and CI/CD | Google Compute Engine (one e2-medium VM in asia-south1), Docker Compose, GitHub Actions, GHCR, Workload Identity Federation |
| Tests | Go `testing`, Vitest with Testing Library and jsdom |

## Architecture

```mermaid
flowchart LR
    Browser["Browser (React SPA)"] -->|"HTTPS, WSS"| Worker["Cloudflare Worker"]
    Worker --> Caddy["Caddy"]
    Caddy -->|"/"| FE["nginx (static app)"]
    Caddy -->|"/api, /ws"| BE["Go backend"]
    BE --> PG[("Postgres")]
    BE -->|"presign, HeadObject"| R2[("Cloudflare R2")]
    Browser -->|"UDP 10000 (SFU media)"| BE
    Browser -->|"TURN 3478"| TURN["coturn"]
    Browser -->|"presigned PUT and GET"| R2
```

The backend is a modular monolith: REST under `/api` (Caddy strips the prefix), a WebSocket at `/ws` for chat events and call signaling, the pion SFU for group calls, and the migration runner. 1:1 calls are peer to peer with TURN as the fallback, group calls are forwarded by the SFU on a single UDP port, and files move directly between the browser and R2. Detailed diagrams are in [docs/architecture.md](docs/architecture.md) and [docs/flows.md](docs/flows.md).

## Local development

Prerequisites are Docker with Compose, plus Go 1.24 and Node.js 20 if you want to run the tests or tooling outside containers.

```bash
make dev           # postgres, backend, frontend (Vite) and coturn via docker-compose.yml
make dev-hot       # postgres plus the backend under Air hot reload and the frontend
make logs          # follow all logs (also: logs-backend, logs-frontend, logs-db)
make dev-down      # stop everything
make clean         # stop and remove containers, volumes and build artifacts
make help          # list all targets
```

The stack is then available at these addresses:

| Service | URL |
| ------- | --- |
| Frontend | http://localhost:5173 |
| Backend API | http://localhost:8080 |
| Swagger UI | http://localhost:8080/swagger/ |
| Health and readiness | http://localhost:8080/healthz and http://localhost:8080/readyz |

The backend creates its schema itself on startup, so no migration command is needed. Redis is optional: start it with `docker compose --profile redis up -d redis` and set `PUBSUB_TYPE=redis`.

### Environment variables

Compose reads a `.env` file in the repository root (git-ignored). Nothing is required to boot the stack in development, but sign-in and uploads need their own credentials. Values are never committed.

| Variable | Needed for | Description |
| -------- | ---------- | ----------- |
| `GOOGLE_CLIENT_ID` | Sign-in | Google OAuth client ID. Sign-in is enabled only when this and the secret are set |
| `GOOGLE_CLIENT_SECRET` | Sign-in | Google OAuth client secret |
| `GOOGLE_REDIRECT_URL` | Sign-in | OAuth callback URL registered with Google, ending in `/auth/google/callback` on the backend |
| `JWT_SIGNING_KEY` | Production | Secret for signing access tokens, at least 32 characters. Development falls back to an insecure built-in key, production refuses to start without one |
| `DATABASE_URL` | Backend | Postgres connection string. Compose sets it for the bundled database |
| `APP_BASE_URL` | Backend | Public URL of the frontend. Used for OAuth redirects and as the allowed CORS and WebSocket origin in production |
| `API_BASE_URL` | Backend | Public URL of the backend API |
| `APP_ENV` | Backend | `development` or `production`. Production tightens CORS and WebSocket origin checks |
| `R2_ACCOUNT_ID` | Uploads | Cloudflare account ID that owns the R2 bucket |
| `R2_ACCESS_KEY_ID` | Uploads | R2 access key ID |
| `R2_SECRET_ACCESS_KEY` | Uploads | R2 secret access key |
| `R2_BUCKET` | Uploads | R2 bucket name. Uploads are disabled when any R2 setting is missing |
| `ICE_STUN_URLS` | Calls | Comma-separated STUN URLs handed to clients |
| `ICE_TURN_URLS` | Calls | Comma-separated TURN URLs handed to clients |
| `TURN_AUTH_SECRET` | Calls | Shared secret that coturn verifies and the backend uses to mint per-user TURN credentials. Compose supplies a development-only default |
| `TURN_CREDENTIAL_TTL` | Calls | Lifetime of minted TURN credentials as a Go duration |
| `SFU_PUBLIC_IP` | Group calls | Public IP the SFU advertises in its ICE candidates when the host is behind 1:1 NAT |
| `SFU_UDP_PORT` | Group calls | Single UDP port shared by every SFU peer connection. Unset means random ports, which is fine on localhost |
| `PUBSUB_TYPE` | Optional | `memory` (default) or `redis` |
| `REDIS_URL` | Optional | Redis connection URL, used when `PUBSUB_TYPE` is `redis` |
| `VITE_API_BASE` | Frontend build | API base URL baked into the frontend bundle |
| `VITE_WS_BASE` | Frontend build | WebSocket URL baked into the frontend bundle |

When running Google sign-in locally, add the callback URL of your local backend to the authorised redirect URIs of the OAuth client.

## Testing

```bash
cd backend && go test ./...       # also: make test (adds -race and coverage)
cd frontend && npm test           # Vitest, one run
cd frontend && npm run lint       # ESLint
make lint                         # go vet and gofmt for the backend
```

Current results: the backend suite runs 263 tests (including subtests) across 10 packages, and the frontend suite runs 262 tests in 21 files. All pass. Backend CI (lint, test against a Postgres service, build) and Frontend CI (test, lint, build) run on pushes and pull requests that touch their directories.

## Deployment

Pushing to `main` triggers the Deploy workflow in GitHub Actions. It builds multi-arch backend and frontend images and pushes them to GHCR, authenticates to Google Cloud with Workload Identity Federation (no stored keys), starts the VM if it is stopped, then deploys over SSH: it copies the compose file, `Caddyfile` and `turnserver.conf`, writes `.env` from GitHub secrets, pulls the images and restarts the stack. The backend applies database migrations when it starts. `scripts/turn-on.sh` and `scripts/turn-off.sh` start and stop the VM with `gcloud`. The Cloudflare Worker in `infra/cloudflare/teatime-proxy/` is deployed separately with wrangler. The full runbook, including secrets, rotation and troubleshooting, is in [docs/deployment.md](docs/deployment.md).

## Project structure

```
.
├── backend/
│   ├── cmd/server/          # entrypoint and composition root
│   ├── internal/
│   │   ├── api/             # REST handlers
│   │   ├── auth/            # JWT, refresh tokens, Google OAuth
│   │   ├── config/          # environment configuration
│   │   ├── database/        # pgx repositories and the migration runner
│   │   ├── domain/          # models and sentinel errors
│   │   ├── middleware/      # per-user rate limiter (not wired in yet)
│   │   ├── pubsub/          # in-memory and Redis pub/sub
│   │   ├── server/          # routes, CORS, logging, recovery
│   │   ├── storage/         # Cloudflare R2 client
│   │   ├── webrtc/          # P2P rooms, pion SFU, TURN credentials
│   │   └── websocket/       # hub, clients and the event protocol
│   ├── migrations/          # SQL migrations 000001 to 000008
│   └── docs/                # generated Swagger files
├── frontend/
│   ├── src/components/      # chat UI, call UI (call/ holds layouts and tiles)
│   ├── src/hooks/           # useAuth, useWebSocket, useWebRTC
│   ├── src/services/        # REST, WebSocket, E2EE, uploads, screen share, call diagnostics
│   └── nginx.conf           # static serving and cache rules
├── infra/
│   ├── Caddyfile            # TLS, origin-auth check, routing
│   ├── turnserver.conf      # coturn configuration
│   └── cloudflare/teatime-proxy/   # edge Worker and wrangler config
├── scripts/                 # turn-on.sh and turn-off.sh (VM start and stop)
├── docs/                    # architecture, flows, deployment, E2EE
├── .github/workflows/       # backend.yml, frontend.yml, deploy.yml
├── docker-compose.yml       # local development stack
└── docker-compose.prod.yml  # production stack on the VM
```

## Documentation

| Document | Contents |
| -------- | -------- |
| [docs/architecture.md](docs/architecture.md) | Component, network and port, and backend package diagrams |
| [docs/flows.md](docs/flows.md) | Sequence diagrams: sign-in, WebSocket, messaging, uploads, calls, screen sharing, deploy |
| [docs/deployment.md](docs/deployment.md) | Runbook: GCP resources, secrets, deploying, rotation, Worker, R2 CORS, troubleshooting |
| [docs/e2ee-v1.md](docs/e2ee-v1.md) | End-to-end encryption design and its limits |
| [frontend/README.md](frontend/README.md) | Frontend layout and scripts |
| Swagger UI | `/swagger/` on the backend (`/api/swagger/` in production) |

## Known limitations

- The backend is designed to run as a single instance. Call rooms, SFU state and OAuth sign-in state live in process memory. Redis pub/sub only spreads chat and signaling events across instances.
- Only direct messages and their attachments are end-to-end encrypted. Group messages are stored as plain text, group call media is decrypted at the SFU (there is no SFrame layer), and call encryption is not bound to user identity. E2EE v1 has no forward secrecy and uses trust on first use.
- Screen sharing is desktop only and shares video without audio. On Linux Wayland the browser needs the matching desktop portal.
- Per-chat mute is stored in the browser, so it does not follow you between devices.
- There is no password login and no email or SMS verification. An account is a Google account.
- Everything runs on one VM, so there is no high availability, and each deploy restarts the stack and ends calls in progress. The Deploy workflow does not wait for CI.
- The per-user rate limiter exists in the code but is not enabled yet.

## License

MIT
