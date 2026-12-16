# Flows

Sequence diagrams for the main runtime flows, written from the code as it stands. The component layout is in [architecture](architecture.md), and operational steps are in the [deployment runbook](deployment.md). In every diagram the Cloudflare Worker and Caddy are collapsed into "Edge" except where they matter: REST calls reach the backend as `/api/...` at the edge and as `/...` on the backend, because Caddy strips the `/api` prefix.

- [Google sign-in and token refresh](#google-sign-in-and-token-refresh)
- [WebSocket connect, auth, room join and reconnect grace](#websocket-connect-auth-room-join-and-reconnect-grace)
- [Sending a group message](#sending-a-group-message)
- [Sending an end-to-end encrypted direct message](#sending-an-end-to-end-encrypted-direct-message)
- [Attachment upload and download](#attachment-upload-and-download)
- [1:1 P2P call](#11-p2p-call)
- [SFU group call](#sfu-group-call)
- [Screen sharing](#screen-sharing)
- [Deploy pipeline](#deploy-pipeline)

## Google sign-in and token refresh

Google is the only sign-in method. The backend keeps the OAuth `state` in memory (one-time use, 10 minute expiry), links a Google identity to an existing user with the same email or creates a new user with a temporary username, and hands the short-lived access token to the SPA in the URL fragment. The refresh token is an opaque random value stored only as a hash in Postgres and delivered as an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. Refresh tokens rotate on every use. Presenting a revoked or expired refresh token is rejected with 401, and the client then signs the user out.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant E as Edge (Worker + Caddy)
    participant API as Backend
    participant G as Google
    participant DB as Postgres

    B->>E: GET /api/auth/google
    E->>API: GET /auth/google
    API-->>B: 307 to Google with a one-time state
    B->>G: consent screen
    G-->>B: redirect to /api/auth/google/callback with code and state
    B->>E: GET /api/auth/google/callback
    E->>API: GET /auth/google/callback
    API->>API: validate and consume state
    API->>G: exchange code, fetch userinfo
    G-->>API: Google profile (email must be verified)
    API->>DB: find identity, else link by email, else create user
    API->>DB: store hashed refresh token
    API-->>B: Set-Cookie refresh_token and 307 to the app with the access token in the URL fragment
    B->>B: read fragment, clear it, keep token in localStorage
    alt new user
        B->>E: POST /api/auth/set-username (Bearer access token)
        E->>API: POST /auth/set-username
        API-->>B: new access token and user
    else existing user
        B->>E: GET /api/users/me (Bearer access token)
        E->>API: GET /users/me
        API-->>B: user profile
    end

    Note over B,API: Later, the 1 hour access token expires
    B->>E: any request (Bearer, expired)
    E->>API: forwarded
    API-->>B: 401
    B->>E: POST /api/auth/refresh (cookie)
    E->>API: POST /auth/refresh
    API->>DB: look up hash, revoke old token, insert new one
    API-->>B: new access token, new refresh cookie
    B->>E: retry the original request once
```

The same refresh is used when the WebSocket rejects a token with `auth_failed`. If the refresh itself fails, the client clears its session and shows the sign-in page.

## WebSocket connect, auth, room join and reconnect grace

A socket is only useful after its first message authenticates it. After `auth.success` the client joins a room for every conversation it belongs to, which subscribes the server to that room's pub/sub topic. Each authenticated socket also subscribes to a personal `user:<id>` topic, which carries call signaling, incoming-call notices and membership events. The client reconnects with exponential backoff (up to eight attempts) and always reconnects when its access token changes.

Call participation is tied to the user rather than to one socket. When a user's last socket closes, the hub waits 25 seconds before removing them from any call. A socket that authenticates inside that window cancels the cleanup and gets its room subscriptions restored, so a token refresh or a brief network drop does not eject anyone from a call.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant H as Hub
    participant DB as Postgres
    participant PS as PubSub
    participant Call as Call handlers

    B->>H: open /ws (Origin checked)
    B->>H: auth with access token
    H->>DB: verify token, confirm the user still exists
    H-->>B: auth.success
    H->>PS: subscribe to the user topic
    loop each conversation
        B->>H: room.join
        H->>DB: is the user a member
        H->>PS: subscribe to the room topic if first local socket
        H->>DB: mark undelivered messages delivered
        H->>PS: receipt.updated to the room, if any were pending
    end

    Note over B,H: Socket drops (network, token refresh, tab closed)
    H->>H: unregister client, leave rooms
    alt the user has another socket open
        H->>H: user stays in any call served by that socket
    else last socket gone
        H->>H: start the 25 second grace timer
    end

    alt reconnect and auth within 25 seconds
        B->>H: open /ws and auth
        H->>H: cancel cleanup, restore room subscriptions
        H-->>B: auth.success, client re-sends room.join
    else timer fires
        H->>Call: HandleDisconnect for SFU and P2P rooms
        Call->>PS: participant_left to the rest of the call
        Call->>DB: record left_at, end the call when empty
    end
```

## Sending a group message

Group messages are not end-to-end encrypted, so the server stores the text as sent. The sender gets its own message back with the `temp_id` it supplied, which lets the UI replace the optimistic copy. Unread counts and read receipts are tracked per conversation and per message in Postgres. The REST route `POST /conversations/{id}/messages` also exists and ends in the same broadcast.

```mermaid
sequenceDiagram
    autonumber
    participant A as Sender browser
    participant H as Hub
    participant DB as Postgres
    participant PS as PubSub
    participant M as Member browsers

    A->>A: show optimistic message with a temp id
    A->>H: message.send (conversation, body, temp_id, optional attachment_id)
    H->>DB: is the sender a member
    opt attachment_id present
        H->>DB: attachment is ready, owned by sender, same conversation
    end
    H->>DB: insert message (body limited to 10000)
    H->>PS: publish message.new on the room topic
    PS-->>H: deliver to every local socket in the room
    H-->>A: message.new with the same temp_id
    H-->>M: message.new
    M->>H: receipt.read (message id)
    H->>DB: mark read
    H->>PS: publish receipt.updated on the room topic
```

## Sending an end-to-end encrypted direct message

Direct messages and their attachments are encrypted in the browser before they leave it. The backend routes opaque `TT1.` envelopes and a database trigger refuses plaintext in a direct-message conversation, so a client that skips encryption gets an `e2ee_required` error. The envelope format, device keys, trust model and limits are described in [e2ee-v1.md](e2ee-v1.md) and are not repeated here.

```mermaid
sequenceDiagram
    autonumber
    participant A as Sender browser
    participant API as Backend REST
    participant H as Hub
    participant DB as Postgres
    participant R as Recipient browser

    A->>API: GET /users/{id}/devices for sender and recipient
    API-->>A: public keys of active devices
    A->>A: encrypt and sign the envelope (TT1.)
    A->>H: message.send with the envelope as body_text
    H->>DB: insert message
    Note over DB: trigger rejects direct-message rows that do not start with TT1.
    H-->>A: message.new (own copy, same temp_id)
    H-->>R: message.new (ciphertext)
    R->>R: verify signature, unwrap key, decrypt
```

## Attachment upload and download

File bytes never pass through the backend. The backend authorises the upload, hands out a presigned PUT URL (15 minutes) and later verifies with `HeadObject` that an object of the declared size really exists before it marks the attachment ready. Only a ready attachment can be referenced by a message. Downloads use a presigned GET URL (1 hour) issued only to members of the conversation. Direct-message attachments are encrypted on the client first and uploaded as opaque `.ttenc` blobs with the content type `application/octet-stream`. The bucket's CORS policy must allow the app origin to `PUT` and `GET` (see the [runbook](deployment.md#r2-cors)).

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant API as Backend
    participant DB as Postgres
    participant R2 as Cloudflare R2

    B->>API: POST /uploads/init (conversation, filename, mime type, size)
    API->>DB: membership and allowed type check, insert attachment (uploading)
    API->>R2: presign PUT for conv/{conversation}/{attachment}
    API-->>B: attachment_id and presigned_url
    B->>R2: PUT the file directly
    B->>API: POST /uploads/complete (attachment_id)
    API->>R2: HeadObject
    alt object missing
        API-->>B: 409 uploaded file not found
    else size differs from the declared size
        API->>R2: delete object
        API->>DB: mark attachment as errored
        API-->>B: 400 size mismatch
    else size matches
        API->>DB: mark attachment ready
        API-->>B: 200 completed
    end
    B->>API: message.send with attachment_id (over the WebSocket)

    Note over B,R2: Download
    B->>API: GET /attachments/{id}/url
    API->>DB: caller is a member of the attachment's conversation
    API->>R2: presign GET
    API-->>B: download URL
    B->>R2: GET the object
```

## 1:1 P2P call

A call in a direct conversation (a conversation that is not a group and has at most two members) is a peer-to-peer WebRTC connection. The backend only relays signaling. `call.join` is sent by one socket, and the hub records that socket as the call's endpoint. Offers, answers and ICE candidates for that user are then delivered to that socket only, and the user's other sockets receive `call.answered_elsewhere` so they stop ringing. Both peers create a connection and may offer, and the lower user ID is the polite peer under perfect negotiation, which resolves simultaneous offers. The `call.config` message carries the ICE servers, including TURN credentials minted for that user: `username = <expiry>:<userID>` and `credential = base64(HMAC-SHA1(TURN_AUTH_SECRET, username))`, valid for `TURN_CREDENTIAL_TTL` (6 hours by default). coturn verifies them with `use-auth-secret`, so no static TURN password exists. The browser gathers host, server-reflexive (STUN) and relay (TURN over UDP or TCP on 3478) candidates and ICE picks the best working pair, so the relay is used only when a direct path fails.

```mermaid
sequenceDiagram
    autonumber
    participant A as Caller browser
    participant H as Hub and call handlers
    participant PS as PubSub (user topics)
    participant B as Callee browser
    participant T as coturn

    A->>H: call.join (room_id = conversation id)
    H->>H: mark this socket as the call endpoint
    H->>PS: call.incoming to every other member
    PS-->>B: call.incoming (rings on all of B's sockets)
    H-->>A: call.config (mode p2p, STUN and TURN with minted credentials)
    B->>H: call.join from the accepting socket
    H-->>B: call.answered_elsewhere to B's other sockets
    H-->>B: call.config (mode p2p, minted credentials)
    H->>PS: call.participant_joined to A
    A->>H: call.offer (target = B, sdp)
    H->>PS: relay to B (only the joined socket receives it)
    PS-->>B: call.offer
    B->>H: call.answer (target = A, sdp)
    H->>PS: relay to A
    PS-->>A: call.answer
    A->>H: call.ice_candidate (target = B)
    H->>PS: relay to B, and B's candidates to A the same way
    alt direct path works
        A-->>B: media flows peer to peer
    else direct path blocked
        A->>T: TURN allocate (3478, minted credentials)
        B->>T: TURN allocate
        A-->>B: media relayed through coturn (UDP 49152-50151)
    end
    B->>H: call.leave
    H->>PS: call.participant_left to A
    H->>H: remove B, record left_at
    A->>H: call.leave
    H->>H: room empty, end the call in the database
```

A callee who declines sends `call.declined`, which the backend relays to the caller and records as the call status. If a join takes the SFU path while a P2P room for the same conversation is still active, the backend sends `call.migration` to the peers, tears the P2P room down and moves everyone to the SFU.

## SFU group call

Group conversations, and any conversation with more than two members, use the pion SFU. Every participant keeps a single `PeerConnection` with the server. Media goes straight from the browser to the SFU over one shared UDP port (10000), and the SFU advertises the VM's public IP as its host candidate. The first offer is created by the server and travels inside `call.config`. After that, either side can renegotiate with `sfu.offer` and `sfu.answer`. The server renegotiates whenever the set of forwarded tracks changes, with a short debounce and a 15 second answer timeout. The `sfu.tracks` message tells each client which track belongs to which user so it can label and remove streams.

```mermaid
sequenceDiagram
    autonumber
    participant A as Browser A
    participant H as Hub and SFU handler
    participant S as SFU (pion, UDP 10000)
    participant B as Browser B (already in the call)

    A->>H: call.join (room_id, call_type)
    H->>H: mark A's socket as the call endpoint
    H->>S: create participant and PeerConnection
    H->>B: call.participant_joined
    H->>S: create the initial offer
    H-->>A: call.config (mode sfu, sdp offer, ICE servers, participants)
    H-->>A: sfu.tracks (current track to user mapping)
    A->>A: set remote description, create answer
    A->>H: sfu.answer
    H->>S: apply answer
    S-->>A: sfu.candidate (server candidates, public IP)
    A->>H: sfu.candidate
    A-->>S: DTLS and SRTP media over UDP 10000
    Note over S: A's tracks arrive
    S->>H: publish sfu.tracks to every participant
    H-->>B: sfu.tracks (A's tracks mapped to A)
    S->>B: add forwarded track and renegotiate
    S-->>B: sfu.offer
    B->>H: sfu.answer
    S-->>A: sfu.offer (B's tracks, same mechanism)
    A->>H: sfu.answer
    Note over A,S: Client side changes use sfu.offer from the browser and sfu.answer from the server
    A->>H: sfu.leave (or the 25 second grace timer fires after a disconnect)
    H->>S: remove A, close its PeerConnection
    S->>B: drop A's tracks and renegotiate
    S-->>B: sfu.offer
    B->>H: sfu.answer
    H->>B: call.participant_left
    H->>H: record left_at, delete the room and end the call when it empties
```

If a peer connection never connects or later fails, the SFU removes that participant through the same leave path.

## Screen sharing

Sharing swaps the outgoing video track instead of negotiating a new connection. The browser captures at most 1920x1080 at 15 fps, the share is hinted as `detail`, and the sender bitrate is capped while sharing. `replaceTrack` keeps the same sender, SSRC and m-line, so peers in a P2P call and the SFU, which forwards RTP as received, need no new offer. The start and stop are announced on `call.mute_update` with `kind: "screen"`, which the backend relays to the other participants in both P2P and SFU rooms. Receivers switch to the presentation layout with the sharer on the stage and everyone else in a filmstrip. Screen sharing is offered on desktop browsers only.

```mermaid
sequenceDiagram
    autonumber
    participant U as Sharer browser
    participant H as Hub
    participant R as Other participants
    participant P as Peers or SFU

    U->>U: getDisplayMedia (max 1920x1080, 15 fps)
    alt picker cancelled or denied
        U->>U: keep the camera, report call.diag
    else capture granted
        U->>P: replaceTrack on every video sender, cap bitrate
        U->>H: call.mute_update (kind screen, screen_sharing true)
        H-->>R: call.mute_update (relayed to everyone else)
        R->>R: show the share on stage
        P-->>R: screen frames arrive on the same video stream
    end
    Note over U,R: A participant who joins mid-share gets the announcement again
    U->>U: user clicks Stop (or the browser's Stop sharing ends the track)
    U->>P: replaceTrack back to the camera track, restore bitrate
    U->>H: call.mute_update (kind screen, screen_sharing false)
    H-->>R: call.mute_update
    R->>R: return to the grid or spotlight layout
```

## Deploy pipeline

The Deploy workflow is triggered by every push to `main` (and manually) and runs next to the Backend CI and Frontend CI workflows. It does not wait for them, so a failing test does not block a deploy. Database migrations are not a separate step: the new backend container applies any pending SQL files with `EnsureSchema` when it starts.

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Push to main
    participant CI as Backend and Frontend CI
    participant GHA as Deploy workflow
    participant GHCR as GHCR
    participant GCP as Google Cloud
    participant VM as VM (SSH)

    Dev->>CI: path-filtered tests, lint and build
    Dev->>GHA: trigger deploy (runs in parallel with CI)
    GHA->>GHCR: build and push backend and frontend images (amd64, arm64)
    GHA->>GCP: authenticate with Workload Identity Federation (OIDC, no keys)
    GHA->>GCP: describe the VM and start it if it is not running
    GHA->>VM: wait until port 22 answers
    GHA->>VM: copy docker-compose.prod.yml, Caddyfile, turnserver.conf
    GHA->>VM: write .env from the ENV_FILE secret plus derived values
    GHA->>VM: set coturn external-ip and static-auth-secret in turnserver.conf
    GHA->>VM: log in to GHCR, validate and pull images
    GHA->>VM: docker compose down, then up -d
    VM->>VM: backend starts and EnsureSchema applies migrations
    GHA->>VM: prune old images
```
