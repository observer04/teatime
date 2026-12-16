# Deployment runbook

How TeaTime is hosted, how it is deployed, and how to operate and debug it. Placeholders such as `<GCP_PROJECT_ID>` stand for values that live in GitHub secrets, your gcloud configuration or the VM; they are deliberately not written down in this public repository. For the design behind these pieces see [architecture](architecture.md) and [flows](flows.md).

- [What runs where](#what-runs-where)
- [GCP resources](#gcp-resources)
- [GitHub secrets](#github-secrets)
- [Deploying](#deploying)
- [Starting and stopping the VM](#starting-and-stopping-the-vm)
- [Checking logs and status](#checking-logs-and-status)
- [Rotating secrets](#rotating-secrets)
- [Updating the Cloudflare Worker](#updating-the-cloudflare-worker)
- [R2 CORS](#r2-cors)
- [Moving to a new VM or IP](#moving-to-a-new-vm-or-ip)
- [Troubleshooting](#troubleshooting)

## What runs where

| Layer | What | Notes |
| ----- | ---- | ----- |
| Edge | Cloudflare Worker `teatime-origin-proxy` (`infra/cloudflare/teatime-proxy/`) on the public hostname | Redirects HTTP to HTTPS, proxies to the origin and adds the secret `X-Teatime-Origin-Auth` header |
| Origin | Caddy container on the VM, ports 80 and 443 | Let's Encrypt certificate for the origin hostname, rejects requests without the origin-auth header, security headers, `/api` and `/ws` to the backend, the rest to the frontend |
| App | `backend` and `frontend` containers from GHCR, `postgres:16-alpine`, optional `redis:7-alpine` (profile `redis`) | Defined in `docker-compose.prod.yml`, working directory `~/teatime` on the VM |
| TURN | `coturn/coturn:4.6-alpine` with host networking | Config in `infra/turnserver.conf`, patched at deploy time |
| Storage | Cloudflare R2 bucket | Presigned uploads and downloads, see [R2 CORS](#r2-cors) |

The origin hostname is a name that resolves to the VM's reserved static IP (an `sslip.io` style name works because Caddy needs a real hostname to get a certificate). It is kept in the `ORIGIN_HOST` GitHub secret and in the Worker's `ORIGIN_HOST` variable.

## GCP resources

Everything lives in one Google Cloud project, in the `asia-south1` region.

- **Compute Engine VM**: one `e2-medium` instance running Ubuntu 24.04 LTS (amd64) with a 30 GB `pd-balanced` boot disk and a network tag that the firewall rules select. The startup script installs Docker Engine and the compose plugin. A non-root deploy user (`<DEPLOY_USER>`) is created from the instance `ssh-keys` metadata and belongs to the `docker` group.
- **Reserved static external IP**, attached to the VM. It keeps the address stable while the VM is stopped (a stopped VM still pays for the disk and the reserved address, but not for compute).
- **VPC firewall rules** targeting the instance tag, all ingress from `0.0.0.0/0`:

| Rule purpose | Allows |
| ------------ | ------ |
| Web and SSH | tcp 22, 80, 443 |
| TURN | tcp 3478, udp 3478, tcp 5349, udp 49152-50151 |
| SFU media | udp 10000 |

- **Workload Identity Federation**: a workload identity pool and an OIDC provider that trust GitHub's token issuer and are restricted to this repository, so the Deploy workflow gets short-lived credentials without any stored key.
- **Deployer service account** that the pool is allowed to impersonate. It has a small custom role with only `compute.instances.get`, `compute.instances.list`, `compute.instances.start`, `compute.instances.stop` and `compute.zoneOperations.get`, which is enough to wake the VM and nothing else. Day to day SSH access is separate, by key.

Firewall rules can be recreated like this (use your own tag name and network):

```bash
gcloud compute firewall-rules create <NAME_PREFIX>-allow-web-ssh --network=default --direction=INGRESS --allow=tcp:22,tcp:80,tcp:443 --target-tags=<NETWORK_TAG>
gcloud compute firewall-rules create <NAME_PREFIX>-allow-turn --network=default --direction=INGRESS --allow=tcp:3478,udp:3478,tcp:5349,udp:49152-50151 --target-tags=<NETWORK_TAG>
gcloud compute firewall-rules create <NAME_PREFIX>-allow-sfu-udp --network=default --direction=INGRESS --allow=udp:10000 --target-tags=<NETWORK_TAG>
```

TCP 5349 is opened for a future TURN over TLS setup, but coturn currently runs with `no-tls` and `no-dtls`, so nothing listens there.

Other one-time pieces outside GCP: the Google OAuth client (the authorised redirect URI must be `https://<APP_HOST>/api/auth/google/callback`), the Cloudflare zone and Worker route for the public hostname, and the R2 bucket with its access keys.

## GitHub secrets

Set these under Settings, Secrets and variables, Actions. Names and purpose only, never commit values.

| Secret | Purpose |
| ------ | ------- |
| `GCP_PROJECT_ID` | Google Cloud project that hosts the VM |
| `GCP_ZONE` | Zone of the VM |
| `GCP_VM_NAME` | Name of the VM instance |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Full resource name of the Workload Identity Federation provider |
| `GCP_SERVICE_ACCOUNT` | Email of the deployer service account that the workflow impersonates |
| `DEPLOY_HOST` | Static public IP of the VM; used for the SSH connection, `PUBLIC_IP`, the coturn `external-ip` and the SFU public address |
| `DEPLOY_USER` | SSH user on the VM |
| `SSH_PRIVATE_KEY` | Private key for the deploy user (the public key is in the VM metadata) |
| `ORIGIN_HOST` | Origin hostname that Caddy serves and gets a certificate for; becomes `CADDY_HOST` |
| `APP_HOST` | Public hostname users visit; used for the frontend build args and for `APP_BASE_URL`, `API_BASE_URL` and `GOOGLE_REDIRECT_URL` |
| `TURN_AUTH_SECRET` | Shared secret for TURN REST credentials; the deploy fails if it is empty |
| `ENV_FILE` | Contents of the production `.env`; see below |

`GITHUB_TOKEN` is provided automatically and is used to push images and to log in to GHCR on the VM.

`ENV_FILE` is written to `.env` on the VM before the deploy appends `PUBLIC_IP`, `APP_HOST`, `CADDY_HOST`, `APP_BASE_URL`, `API_BASE_URL`, `GOOGLE_REDIRECT_URL` and `TURN_AUTH_SECRET`. It should therefore contain the remaining application settings: `JWT_SIGNING_KEY` (at least 32 characters), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `CADDY_ORIGIN_AUTH` (must equal the Worker's `ORIGIN_AUTH_SECRET`; leaving it empty disables the origin check), and optionally `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `SFU_UDP_PORT`, `PUBSUB_TYPE` and `REDIS_URL`. The environment variable reference is in the [README](../README.md#configuration).

## Deploying

A deploy happens automatically on every push to `main`. It can also be started by hand from the Actions tab (Deploy to GCP, Run workflow) or with `gh workflow run deploy.yml`.

The workflow builds and pushes both images, authenticates with Workload Identity Federation, starts the VM if it is not running, waits for SSH, copies `docker-compose.prod.yml`, `infra/Caddyfile` and `infra/turnserver.conf` to `~/teatime`, writes `.env`, patches `turnserver.conf` (`external-ip=<public>/<private>` and `static-auth-secret`), logs in to GHCR, pulls the images, runs `docker compose down` and then `up -d`, and prunes old images. The stack restarts on every deploy, so connected users reconnect and calls in progress end. Database migrations are applied by the backend itself at startup (`EnsureSchema` runs the pending files from `backend/migrations`), so there is no separate migration step. The step by step diagram is in [flows](flows.md#deploy-pipeline).

The Deploy workflow does not wait for Backend CI or Frontend CI, which run in parallel on the same push. Check that CI is green before merging to `main`.

After a deploy, verify:

```bash
curl -fsS https://<APP_HOST>/api/healthz
curl -fsS https://<APP_HOST>/api/readyz
```

`/healthz` answers as long as the process is up and `/readyz` also checks the database.

## Starting and stopping the VM

The VM is stopped between demos to save money. A deploy wakes it automatically. To do it by hand:

```bash
./scripts/turn-on.sh
./scripts/turn-off.sh
```

Both scripts use `gcloud`, so you need to be logged in (`gcloud auth login`). They use a gcloud configuration named `teatime` when one exists, so your active configuration is not changed. They read these optional environment variables: `GCP_PROJECT_ID`, `GCP_ZONE`, `GCP_VM_NAME`, `DEPLOY_USER` and `TEATIME_APP_URL`. `turn-on.sh` waits until the VM is `RUNNING` and prints its public IP and the app URL. `turn-off.sh` stops the VM and confirms it is `TERMINATED`. A stopped VM keeps its disk and its reserved IP, which still cost a little. Containers use `restart: unless-stopped`, so the stack comes back by itself when the VM boots.

## Checking logs and status

SSH to the VM as the deploy user, then work from the project directory:

```bash
ssh <DEPLOY_USER>@<VM_PUBLIC_IP>
cd ~/teatime
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f --tail=200 backend
docker compose -f docker-compose.prod.yml logs --since=15m caddy
docker compose -f docker-compose.prod.yml logs --since=15m coturn
```

The backend logs one JSON object per line (Go `slog`), so `jq` works well:

```bash
docker logs teatime-backend 2>&1 | jq -c 'select(.level=="ERROR")'
```

Check that the SFU port is bound with `docker compose -f docker-compose.prod.yml ps backend` (it should list `10000/udp`) and that coturn is listening with `ss -lunp | grep 3478`. The GitHub Actions run log shows the deploy output, including the generated coturn `external-ip` line.

## Rotating secrets

### TURN secret

1. Generate a new random value, for example `openssl rand -base64 32`.
2. Update the `TURN_AUTH_SECRET` GitHub secret.
3. Run the Deploy workflow. It writes the value into `.env` (for the backend) and into `static-auth-secret` in `turnserver.conf` (for coturn) and recreates both containers.

The backend and coturn must always hold the same value, and the deploy is what keeps them in sync, so do not edit only one side on the VM. Credentials minted from the old secret stop working when coturn restarts. Clients receive fresh credentials in the next `call.config`, so only a relayed call that is in progress during the deploy is affected.

### Origin-auth secret

The same value lives in two places: the Worker secret `ORIGIN_AUTH_SECRET` and `CADDY_ORIGIN_AUTH` inside the `ENV_FILE` GitHub secret. Caddy compares them on every request, so the site returns 403 between the two changes. Do them back to back:

1. Generate a new value.
2. Update `CADDY_ORIGIN_AUTH` in the `ENV_FILE` secret and run the Deploy workflow.
3. Immediately run `npx wrangler secret put ORIGIN_AUTH_SECRET` in `infra/cloudflare/teatime-proxy/` and paste the same value.
4. Confirm the site loads, and that a direct request to the origin hostname returns 403.

### Other secrets

`JWT_SIGNING_KEY` changes invalidate every access token, so users have to refresh (their refresh cookies keep working). The Google client secret and the R2 keys are replaced in `ENV_FILE` followed by a deploy. `SSH_PRIVATE_KEY` is replaced together with the public key in the VM metadata.

## Updating the Cloudflare Worker

The Worker source is `infra/cloudflare/teatime-proxy/worker.js` and its configuration is `wrangler.jsonc` in the same directory. It reads the `ORIGIN_HOST` variable (the origin hostname) and the `ORIGIN_AUTH_SECRET` secret. Deploys are manual, because GitHub Actions does not publish the Worker:

```bash
cd infra/cloudflare/teatime-proxy
npx wrangler login
npx wrangler deploy
npx wrangler secret put ORIGIN_AUTH_SECRET
npx wrangler tail
```

You need to be logged in to the Cloudflare account that owns the zone. `wrangler deploy` publishes the code and the `vars` and route from `wrangler.jsonc`, `secret put` is only needed when the secret changes, and `tail` streams live request logs. The route covers the public hostname, so no DNS change is needed for a code update.

## R2 CORS

Browsers upload to R2 with a presigned `PUT` and download with a presigned `GET`, so the bucket needs a CORS policy for the app origin. The bucket's CORS is managed in the Cloudflare dashboard of the account that owns the bucket, not in this repository. In that dashboard open R2, pick the bucket, then Settings and CORS policy, and allow:

- Allowed origins: `https://<APP_HOST>` (add `http://localhost:5173` for local development)
- Allowed methods: `GET`, `PUT`, `HEAD`
- Allowed headers: `Content-Type` (and any other header the client sends on the PUT)
- Expose headers: `ETag`
- Max age: a day is fine

If uploads fail in the browser with a CORS error on the `PUT` to the storage host while the `/uploads/init` call succeeded, this policy is the cause.

## Moving to a new VM or IP

1. Reserve or note the new static IP and attach it to the VM.
2. Update the `DEPLOY_HOST` GitHub secret and the `ORIGIN_HOST` GitHub secret (the new origin hostname for that IP).
3. Update the `ORIGIN_HOST` value in `infra/cloudflare/teatime-proxy/wrangler.jsonc` and run `npx wrangler deploy`.
4. Run the Deploy workflow. Caddy requests a new certificate for the origin hostname over HTTP-01, so port 80 must be reachable from the internet. The deploy also refreshes `PUBLIC_IP`, the coturn `external-ip` and the SFU public address.

## Troubleshooting

### Reading call.diag logs

During a call each browser sends `call.diag` events over its WebSocket. The backend logs them at INFO with the user, room, event name, a JSON `data` field and the user agent, and never forwards them to other users. They are rate limited and size limited, so they are safe to leave on. Pull a call out of the logs like this:

```bash
docker logs --since=30m teatime-backend 2>&1 | jq -c 'select(.msg=="call.diag") | {t: .time, user: .user_id, room: .room_id, event: .event, data: .data}'
```

Group by `user_id` and read the events in order. The useful ones are:

- `ice_connection_state` and `connection_state` show whether the connection reached `connected`, or ended in `failed` or `disconnected`. The terminal events include `local_candidates` and `remote_candidates` counts by type (`host`, `srflx`, `relay`).
- `selected_pair` shows the candidate types that were actually chosen. `relay` on either side means the call is going through coturn.
- A local candidate summary with no `relay` entry means the browser could not get a TURN allocation. Check the coturn logs, the firewall rules for 3478 and 49152-50151, and that credentials are being issued (`TURN_AUTH_SECRET` is set and `ICE_TURN_URLS` is not empty).
- A failed SFU call shows `sfu_stats` events every few seconds with packets received and lost, frames decoded and bytes sent. All zeros while connected point at the media path (UDP 10000 or the public IP setting) and not at signaling. `sfu_track_added` and `sfu_track_removed` show track forwarding.
- `offer_resent` means an offer went unanswered and was sent again (the other side was still starting or its socket was reconnecting).
- `screen_share_start`, `screen_share_stop` and `screen_share_cancelled` trace screen sharing, and `error` events carry a `stage` and a short message (for example `getUserMedia` or `replaceTrack_start`).

### Stale browser tabs running old builds

After a deploy, a tab that was open before it keeps running the old JavaScript until it is reloaded, and it may speak an older signaling protocol. `index.html` is served with `no-cache`, so a normal reload picks up the new hashed assets, while `/assets/*` are immutable. When a call or a feature misbehaves for one person only, ask them to hard reload (or close the old tabs) before debugging anything else. Check the browser's network tab to confirm the asset filenames match the latest deploy.

### Testing calls: one tab per account

Call signaling is addressed to the one socket that joined the call, and a user's other sockets are told `call.answered_elsewhere`. Opening the same account in two tabs, or two windows on one machine, makes them compete for the same call and look broken. Use one tab per account, with a different account in each browser profile or a private window. Two browsers on one machine may also fight over a single camera, so use two devices or a virtual camera when that happens.

### Screen share on Linux Wayland

On a Wayland desktop the browser can only capture the screen through the desktop portal. If the share picker never appears, shows an empty list or the capture is black, install the portal that matches the desktop, for example `xdg-desktop-portal-gnome` on GNOME, then restart the portal service or log out and in. Screen share is not offered at all on mobile browsers, by design.

### Calls connect but there is no video, or only one direction

Work down the list: confirm both users are in the same room in the `call.diag` log, then check `selected_pair`, then the firewall rules and coturn logs. For group calls confirm that UDP 10000 is open in the firewall, that `10000/udp` is published on the backend container, and that `SFU_PUBLIC_IP` equals the VM's public IP (`PUBLIC_IP` in `.env`). If the VM was recreated with a new IP, [update the IP everywhere](#moving-to-a-new-vm-or-ip).

### The site returns 403 "Forbidden"

Caddy is rejecting a request without the right `X-Teatime-Origin-Auth` header. Either the request bypassed the Worker (expected, for direct hits on the origin) or the Worker secret and `CADDY_ORIGIN_AUTH` differ (see [rotating the origin-auth secret](#origin-auth-secret)).

### Certificate errors on the origin

Caddy gets its certificate with HTTP-01, so port 80 must reach the VM and the origin hostname must resolve to the VM's current IP. Look at `docker compose ... logs caddy` for the ACME error. The certificates are kept in the `caddy_data` volume, so avoid `docker compose down -v` on the VM, which would delete them, the database and the Redis data.

### The deploy fails

The Actions log shows which step failed. Common causes are a missing `TURN_AUTH_SECRET` secret (the job stops on purpose), the VM not answering on port 22 within five minutes after the wake-up, an `ENV_FILE` that is missing a required variable (compose validation prints it), and a GHCR pull that fails because the package is private and the token lacks access.

### Redis

Redis is optional and off by default. It lets pub/sub events cross several backend instances, but call state and OAuth state stay in the memory of one process, so keep a single backend instance. The deploy workflow starts the compose file without the `redis` profile. To try it, add `PUBSUB_TYPE=redis`, `REDIS_URL=redis://redis:6379` and `COMPOSE_PROFILES=redis` to `ENV_FILE` (compose reads `COMPOSE_PROFILES` from `.env`) and deploy.
