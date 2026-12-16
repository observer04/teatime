# Architecture

TeaTime is a modular monolith. One Go binary serves REST, WebSocket signaling, the pion SFU and migrations, next to a Postgres database, an nginx container that serves the built React app, a Caddy reverse proxy and a coturn TURN server, all on a single Google Cloud VM. Cloudflare sits in front as the public edge and also hosts the object storage. See [README](../README.md) for the feature overview and [flows](flows.md) for sequence diagrams.

## System components

```mermaid
flowchart LR
    Browser["Browser (React SPA)"]
    Worker["Cloudflare Worker"]
    R2[("Cloudflare R2")]
    Google["Google OAuth"]
    GH["GitHub Actions"]
    GHCR[("GHCR images")]

    subgraph VM["GCP Compute Engine VM (docker compose)"]
        Caddy["Caddy (TLS, security headers)"]
        FE["frontend (nginx)"]
        BE["backend (Go)"]
        PG[("Postgres")]
        TURN["coturn (host network)"]
    end

    Browser -->|"HTTPS and WSS"| Worker
    Worker -->|"HTTPS + origin-auth header"| Caddy
    Caddy -->|"everything else"| FE
    Caddy -->|"/api and /ws"| BE
    BE --> PG
    Browser -->|"SFU media, UDP 10000"| BE
    Browser -->|"STUN/TURN 3478, relay ports"| TURN
    Browser -->|"presigned PUT and GET"| R2
    BE -->|"presign, HeadObject"| R2
    Browser -->|"sign-in redirects"| Google
    BE -->|"code exchange"| Google
    GH -->|"push images"| GHCR
    GHCR -->|"pulled by SSH deploy"| VM
```

The public hostname is served by a Cloudflare Worker that redirects plain HTTP to HTTPS and proxies every request to the origin. The Worker adds a secret `X-Teatime-Origin-Auth` header, and Caddy answers 403 to anything that lacks it, so the origin cannot be used directly. Caddy terminates TLS for the origin hostname with a Let's Encrypt certificate, adds HSTS, `nosniff`, `X-Frame-Options: DENY` and a referrer policy, strips the `/api` prefix before proxying to the backend, proxies `/ws` unchanged, and sends everything else to the frontend nginx container. nginx serves the Vite build with `no-cache` on `index.html` and one-year `immutable` caching on `/assets/`, and falls back to `index.html` for client-side routes.

Media never goes through the Worker. 1:1 calls are peer to peer and fall back to the coturn relay, group calls go straight from the browser to the pion SFU on a single UDP port, and file bytes go straight from the browser to R2 using presigned URLs. Both coturn and the SFU advertise the VM's public address because the VM sits behind 1:1 NAT.

CI/CD is entirely GitHub Actions. A push to `main` builds multi-arch (amd64 and arm64) backend and frontend images, pushes them to GHCR, authenticates to Google Cloud with Workload Identity Federation (no stored keys), starts the VM if it is stopped, then copies the compose file, `Caddyfile` and `turnserver.conf` over SSH and restarts the stack. See the [deploy pipeline](flows.md#deploy-pipeline) and the [runbook](deployment.md).

## Network and ports

```mermaid
flowchart LR
    Browser["Browser"]
    Runner["GitHub Actions runner"]
    CF["Cloudflare edge and Worker"]

    subgraph FW["GCP VPC firewall (rules target the instance network tag)"]
        F1["tcp 80, 443"]
        F2["tcp 22"]
        F3["udp 10000"]
        F4["tcp+udp 3478, tcp 5349, udp 49152-50151"]
    end

    subgraph VM["VM"]
        Caddy["Caddy :80 :443"]
        SSHD["sshd :22"]
        BE["backend: udp 10000 published, :8080 internal"]
        FE["frontend nginx :80 internal"]
        PG[("postgres :5432 internal")]
        TURN["coturn (host network)"]
    end

    Browser -->|"443"| CF
    CF -->|"443"| F1
    F1 --> Caddy
    Runner -->|"22"| F2
    F2 --> SSHD
    Browser -->|"SFU media"| F3
    F3 --> BE
    Browser -->|"TURN and relay"| F4
    F4 --> TURN
    Caddy -->|"docker network"| BE
    Caddy -->|"docker network"| FE
    BE -->|"docker network"| PG
```

| Port | Protocol | Where | Purpose |
| ---- | -------- | ----- | ------- |
| 443 | TCP | Caddy | HTTPS from the Cloudflare Worker (the app and API, plus the WebSocket) |
| 80 | TCP | Caddy | Let's Encrypt HTTP-01 challenges and the HTTP to HTTPS redirect |
| 22 | TCP | sshd | Deploy over SSH from GitHub Actions and operator access |
| 10000 | UDP | backend (published by compose) | SFU media for group calls, one shared ICE UDP mux port (`SFU_UDP_PORT`) |
| 3478 | UDP and TCP | coturn | STUN and TURN, including TURN over TCP |
| 5349 | TCP | coturn | Open in the firewall but unused: coturn runs with `no-tls` and `no-dtls` |
| 49152-50151 | UDP | coturn | TURN relay allocations (`min-port` and `max-port` in `infra/turnserver.conf`) |
| 8080, 80 | TCP | backend, nginx | Internal to the compose network only, never published |
| 5432 | TCP | postgres | Internal to the compose network in production, published to the host only by the dev compose file |

Three firewall rules are attached to the VM through its network tag: one for web and SSH (TCP 22, 80, 443), one for TURN (TCP and UDP 3478, TCP 5349, UDP 49152-50151) and one for the SFU (UDP 10000). The backend publishes UDP 10000 with a plain Docker port mapping, and pion is told the VM's public IP (`SFU_PUBLIC_IP`) so it advertises that address in its ICE host candidates (NAT 1:1). coturn writes `external-ip=<public>/<private>` into its config at deploy time for the same reason. The Cloudflare proxy only carries HTTP and WebSocket traffic, which is why the media ports are opened on the VM directly.

## Backend package layout

```mermaid
flowchart TD
    cmd["cmd/server (composition root)"]
    server["server (routes, CORS, logging)"]
    api["api (REST handlers)"]
    ws["websocket (hub, clients, events)"]
    rtc["webrtc (P2P rooms, SFU, TURN credentials)"]
    db["database (pgx repositories, migrations)"]
    auth["auth (JWT, Google OAuth)"]
    storage["storage (R2 via S3 API)"]
    pubsub["pubsub (memory or Redis)"]
    config["config (environment)"]
    domain["domain (models, errors)"]

    cmd --> server
    cmd --> config
    server --> api
    server --> ws
    api --> auth
    api --> db
    api --> storage
    api --> ws
    ws --> rtc
    ws --> pubsub
    ws --> db
    ws --> auth
    rtc --> pubsub
    rtc --> db
    db --> domain
    auth --> domain
```

`cmd/server/main.go` is the composition root: it loads configuration, connects to Postgres, applies the SQL files in `backend/migrations` with `database.EnsureSchema` (tracked in a `schema_migrations` table, so migrations run at every backend start), builds the repositories and services, picks the pub/sub implementation, starts the SFU UDP mux and the WebSocket hub, and then serves HTTP until it receives SIGINT or SIGTERM. Every other package takes its dependencies by constructor.

- `internal/server` registers the routes with the standard library `ServeMux` (`/healthz`, `/readyz`, `/swagger/`, the REST resources, `/ws`) and chains request-ID, CORS (the allowed origin is `APP_BASE_URL` in production), request logging and panic recovery.
- `internal/api` holds the REST handlers: OAuth, token refresh and logout, users, conversations and messages, group roles, call history, the E2EE device directory and uploads. It uses `websocket` only to broadcast membership and message events, and `storage` for presigned URLs.
- `internal/websocket` owns the connection lifecycle and the event protocol. The hub tracks sockets per user and per conversation room, fans events out through pub/sub, and routes call signaling to the `webrtc` handlers. It also owns the 25 second call-cleanup grace period and the `call.diag` logger.
- `internal/webrtc` holds the 1:1 P2P rooms and signaling relay, the pion SFU (one `PeerConnection` per participant, forwarded tracks, server-driven renegotiation) and the TURN credential minting.
- `internal/database` has the pgx repositories (users and refresh tokens, conversations and messages, attachments, calls, E2EE devices) and the migration runner.
- `internal/auth` issues and validates HS256 access tokens (1 hour) and opaque refresh tokens (30 days, stored hashed) and wraps the Google OAuth client.
- `internal/pubsub` defines the `PubSub` interface with an in-memory implementation and a Redis one, selected with `PUBSUB_TYPE`.
- `internal/storage` is the Cloudflare R2 client (presigned PUT and GET, `HeadObject`, delete) on top of the AWS S3 SDK.
- `internal/config` reads environment variables, and `internal/domain` holds the shared models and sentinel errors that every layer imports (those edges are left out of the diagram).
- `internal/middleware` contains a per-user rate limiter that is not wired into the server yet.

Active call state (P2P rooms, SFU rooms and peer connections) and OAuth state tokens are held in the memory of the single backend process. Redis pub/sub lets event fan-out span several instances, but calls and sign-in state do not, so the supported deployment is one backend instance.
