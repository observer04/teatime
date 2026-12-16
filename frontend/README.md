# TeaTime Frontend

The React single-page app for TeaTime: a WhatsApp-style chat UI with calls and screen sharing. It is built with Vite and Tailwind CSS and served in production by nginx behind Caddy. See the [root README](../README.md) for the whole system, [architecture](../docs/architecture.md) for how the pieces connect and [E2EE](../docs/e2ee-v1.md) for the encryption design.

## Scripts

```bash
npm install
npm run dev      # Vite dev server on port 5173
npm test         # Vitest, one run (npm run test:watch to watch)
npm run lint     # ESLint
npm run build    # production build into dist/
```

## Environment variables

The API and WebSocket URLs are baked in at build time. For local development the root `docker-compose.yml` sets them, or create a `.env` file here:

| Variable | Description |
| -------- | ----------- |
| `VITE_API_BASE` | Base URL of the backend REST API |
| `VITE_WS_BASE` | URL of the backend WebSocket endpoint, ending in `/ws` |

If they are unset, the app falls back to the page origin (`/api` and `/ws`), which is how production is wired. The deploy workflow passes both as Docker build arguments.

## Layout

- `src/components/` holds the chat UI: the layout and sidebar, the chat header and its ⋮ menu, the group info and contact info drawer, the message list and input (attachments and voice notes), modals for new chats, groups, search, starred messages and profile, and the call screens.
- `src/components/call/` holds the call layout engine (grid, presentation with a filmstrip, spotlight, 1:1 picture-in-picture), the participant tile, the active-speaker detection and the video pool.
- `src/hooks/` holds `useAuth` (session and token refresh events), `useWebSocket` (chat events, sending, receipts) and `useWebRTC` (P2P and SFU calls, perfect negotiation, screen sharing).
- `src/services/` holds the REST client with transparent token refresh (`api.js`), the WebSocket client with reconnect (`websocket.js`), the E2EE implementation (`e2ee.js` and `e2ee/`), uploads (`upload.js`), screen capture (`screenShare.js`) and call diagnostics (`callDiag.js`).
- `nginx.conf` serves the build with `no-cache` on `index.html` and long-lived immutable caching for `/assets/`.

## Tech stack

React 19, Vite 7, Tailwind CSS 3, Radix UI primitives, lucide icons, the Web Crypto API, native WebSocket and WebRTC, and Vitest with Testing Library for tests.
