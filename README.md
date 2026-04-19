# Voxa MVP

Voxa is a desktop-first, web-friendly, self-hostable communication app for small communities and private groups. This MVP focuses on working text chat, presence, typed realtime events, and mesh WebRTC calls that can be started locally with Docker Compose.

## What is included

- Registration and login with JWT access tokens
- Workspace creation with owner/member roles
- Text, voice, and stage-like channels
- Realtime text messages over REST + Socket.IO fanout
- Typing indicators, timestamps, unread counters, and presence
- 1:1 and group voice/video calls in small rooms
- Screen sharing with browser `getDisplayMedia`
- PostgreSQL persistence with Prisma
- Redis-backed ephemeral state for presence, typing, and live call participants
- Seeded demo accounts and demo workspaces

## Architecture

### Frontend

- `apps/frontend`: Next.js app router UI
- Zustand keeps auth, workspace/channel selection, unread state, and current call metadata
- Socket.IO client handles reconnect and typed event channels
- `MeshCallController` manages browser media devices and peer-to-peer WebRTC mesh

### Backend

- `apps/backend`: Express API + Socket.IO signaling server
- Prisma handles database access and migrations
- Redis is wrapped behind an `EphemeralStateStore` abstraction so the live-state layer can later be replaced or scaled out
- Realtime chat and signaling use explicit event names instead of a shared untyped socket stream
- Call persistence is modeled through `CallSession` and `CallParticipant`, while the live participant map stays ephemeral

### Shared contracts

- `packages/shared`: Zod payload schemas, DTOs, and socket event names used by both frontend and backend

## Project structure

```text
.
|-- apps
|   |-- backend
|   |   |-- prisma
|   |   |   |-- migrations
|   |   |   |-- schema.prisma
|   |   |   `-- seed.ts
|   |   |-- src
|   |   |   |-- app.ts
|   |   |   |-- config.ts
|   |   |   |-- http.ts
|   |   |   |-- prisma.ts
|   |   |   |-- realtime.ts
|   |   |   |-- security.ts
|   |   |   |-- server.ts
|   |   |   |-- services.ts
|   |   |   `-- state.ts
|   |   `-- tests
|   `-- frontend
|       |-- app
|       |   |-- globals.css
|       |   |-- layout.tsx
|       |   `-- page.tsx
|       `-- src
|           |-- components
|           |   |-- app-shell.tsx
|           |   `-- call-room.tsx
|           |-- lib
|           |   |-- api.ts
|           |   |-- socket.ts
|           |   `-- webrtc.ts
|           `-- store
|               `-- app-store.ts
|-- packages
|   `-- shared
|       `-- src
|           `-- index.ts
|-- .env.example
|-- docker-compose.yml
|-- Dockerfile.backend
|-- Dockerfile.frontend
`-- README.md
```

## Module map

- `apps/backend/src/config.ts`: environment parsing and runtime config
- `apps/backend/src/security.ts`: password hashing, JWT issuing, auth middleware
- `apps/backend/src/services.ts`: access checks, workspace/channel/message logic, call session orchestration
- `apps/backend/src/http.ts`: REST routes, validation, rate limiting, health endpoint
- `apps/backend/src/realtime.ts`: presence, typing, signaling, join/leave call handling
- `apps/backend/src/state.ts`: memory/Redis abstraction for ephemeral state
- `apps/frontend/src/lib/api.ts`: typed REST client
- `apps/frontend/src/lib/socket.ts`: Socket.IO connection lifecycle
- `apps/frontend/src/lib/webrtc.ts`: local media, peer connections, track replacement, screen share
- `apps/frontend/src/components/app-shell.tsx`: overall desktop layout and data wiring
- `apps/frontend/src/components/call-room.tsx`: active call UI with grid layout and active-speaker hint
- `packages/shared/src/index.ts`: shared Zod schemas, DTOs, and socket event names

## Data model

Prisma models included in the MVP:

- `User`
- `Session`
- `Workspace`
- `WorkspaceMember`
- `Channel`
- `ChannelMember`
- `Message`
- `CallSession`
- `CallParticipant`

## Environment

Copy `.env.example` to `.env` and adjust secrets if needed.

Required values:

- `VOXA_POSTGRES_USER`
- `VOXA_POSTGRES_PASSWORD`
- `VOXA_POSTGRES_DB`
- `DATABASE_URL`
- `REDIS_URL`
- `JWT_SECRET`
- `CORS_ALLOWED_ORIGINS`
- `NEXT_PUBLIC_API_URL`
- `NEXT_PUBLIC_WS_URL`

Defaults match the requested ports:

- frontend: `3000`
- backend: `4000`
- postgres: `5432`
- redis: `6379`

## Local run

### One-command Docker start

1. Copy `.env.example` to `.env`
2. Run `docker compose up --build`
3. Open `http://localhost:3000`

Backend startup automatically runs:

- Prisma generate
- Prisma migrate deploy
- Prisma seed

### Local development without Docker

1. Install dependencies with `npm install`
2. Ensure PostgreSQL and Redis are running locally or via `docker compose up postgres redis`
3. Copy `.env.example` to `.env` and adjust `DATABASE_URL`/`REDIS_URL` if needed
4. Run `npm run dev`

## Demo data

Seeded users:

- `demo@voxa.local` / `demo1234`
- `alice@voxa.local` / `demo1234`
- `bob@voxa.local` / `demo1234`

Seeded spaces:

- `Demo Community`: group text + voice + stage channels
- `Project Duo`: 2-member workspace that models a private 1:1 chat/call in the MVP

## Manual verification scenarios

Open two or three browser windows with different demo accounts and verify:

1. Register a new user and log in
2. Log in with seeded demo accounts
3. Create a workspace
4. Create text, voice, and stage channels
5. Open a text channel and confirm message history loads
6. Send messages and confirm realtime delivery in another window
7. Type in the composer and confirm typing indicator appears
8. Switch channels and confirm unread badges change
9. Check online/offline indicators when another window connects or disconnects
10. Join a voice room from two users and confirm audio works
11. Join with video and confirm remote video tiles update
12. Toggle mute and confirm UI state updates for other participants
13. Toggle camera and confirm UI state updates for other participants
14. Start screen share and confirm it replaces the outgoing video track
15. Close/reopen a tab and confirm Socket.IO reconnects and the room can be rejoined

## Tests

Backend includes basic tests for:

- auth service behavior
- channel creation permissions
- message sanitization

Run with:

```bash
npm run test --workspace @voxa/backend
```

## MVP limitations

- Calls use browser-to-browser mesh. Practical room size is about 6-8 participants.
- Stage channels are audio-first; audience/speaker moderation is a future step.
- No dedicated DM entity yet. Private chat is modeled as a 2-member workspace.
- No file upload, push notifications, or mobile app clients.
- No refresh token flow yet; sessions are stored for audit and future expansion, but the MVP actively uses access tokens only.
- No TURN/STUN infrastructure is bundled. Local testing works best on the same machine or LAN. Production deployments should add TURN.
- No end-to-end encryption in the MVP.

## Production next steps

- Add refresh tokens, revocation, email verification, and password reset
- Add TURN/STUN configuration and optionally an SFU such as mediasoup or LiveKit
- Move from single-node socket state to Redis pub/sub or a dedicated signaling layer
- Add workspace invites and finer channel permissions
- Add observability: metrics, tracing, structured request IDs, and log shipping
- Add pagination, richer moderation, uploads, and message edits/deletes
- Harden rate limiting, CSP, CSRF strategy, and secure cookie/session handling where appropriate
