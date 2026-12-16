# Architecture

```
 Phone (browser)                     Server (Node 22)                         TV (browser)
 ───────────────                     ───────────────                         ────────────
 DeviceMotion 60-120 Hz              Fastify: static files, /api/*            React overlay (lobby, HUD,
   │                                 Socket.IO: rooms, validation,            results) over the 2D
 motion-engine MotionDetector        rate limits                              character stage (art, FX,
   │ impact (low latency) ─────────▶ Room ──▶ turn:impact ──────────────────▶ instant reaction + SFX
   │ gesture window (≤560 samples) ─▶ scoring: analyzeTrace + scoreGesture     │
   │                                  (authoritative, deterministic)          │
   │                                 game-engine Game (pure state machine)    │
   ◀──────────── room:state ─────────┴──────────── room:state ────────────────▶ score reveal, leaderboard
                                     Store: memory or Postgres (Drizzle)
```

## Packages

| Package | Responsibility | Depends on |
| --- | --- | --- |
| `@sma/shared` | Protocol schemas (zod), public types, constants, i18n dictionaries, character + voice manifests, nickname sanitising | zod |
| `@sma/motion-engine` | Sample normalisation, filters, gesture analysis (`analyzeTrace`), live `MotionDetector`, calibration, synthetic fixtures | – |
| `@sma/scoring-engine` | `scoreGesture` (motion) and `scoreTouch` (fallback): deterministic 0–999 | motion-engine, shared |
| `@sma/game-engine` | `Game`: modes, turn slots, attempts, tie-breaks, eliminations, leaderboard. Pure: time is passed in, no I/O | shared |
| `apps/server` | Rooms, sockets, host permissions, reconnection, bots/demo, persistence, metrics | all packages |
| `apps/web` | TV app, phone app, diagnostics, character stage, audio | all packages |

Workspace packages are consumed as TypeScript source; the server is bundled with tsup and the
web app with Vite.

## Server

* **RoomManager**: creates rooms with unguessable 6-character codes (`crypto.randomInt`,
  alphabet without 0/O/1/I/L), enforces `MAX_ROOMS`, sweeps idle rooms (`ROOM_IDLE_MINUTES`).
  Rooms are fully isolated: Socket.IO channels `tv:<code>`, `room:<code>`, `p:<code>:<player>`.
* **Room**: players, host, approvals, settings, the current `Game`, timers. All state changes go
  through `afterGameMutation()` which persists, reschedules the next deadline and broadcasts
  one `room:state` snapshot.
* **Host**: the first joiner becomes host atomically (single-threaded event loop, checked in
  `join`). If the host disconnects, a grace timer (`HOST_GRACE_MS`, 30 s) transfers the role to
  the longest-connected player. Host-only events are checked server-side (`asHost`).
* **Sessions**: on join the server returns a random session token; only its SHA-256 digest is
  stored. Phones keep the token in `localStorage` and resume after refreshes or network drops
  (`player:resume`). A second tab with the same token takes over the session.
* **TV reconnect**: the TV keeps its own token in `sessionStorage`; a refreshed TV reclaims the
  same room.
* **Turn security**: every attempt has a server-issued id, a GO time and a deadline. The server
  rejects attempts for the wrong player, stale/used ids, gestures that start before GO (with a
  120 ms clock tolerance), late submissions and invalid gestures. Clients never send scores.
* **Validation & limits**: every client event is parsed with zod; large payloads are capped;
  per-IP token buckets limit room creation and joins; per-socket limits protect hot events.
* **Persistence**: `Store` interface with `MemoryStore` (default) and `PgStore` (Drizzle,
  migrations in `apps/server/drizzle`). Stored: rooms, games, attempts with score, category,
  score components and controller kind. Not stored: raw motion samples, IP addresses, tokens.
* **Metrics**: `/api/metrics` exposes room/socket counts, memory and rolling latency percentiles
  (phone detection, phone→server, server processing, TV render, peak→TV render).

## Game flow

`Game` is a pure state machine driven by `tick(now)` and by events (`checkAttempt`,
`recordAttempt`, `skip`, `setConnected`, `pause`, ...). Turn stages:
`announce → countdown → go → (resolving) → result`, then the next slot. Phases:
`intro → playing → roundSummary → … → finished`.

* Classic: N attempts per player; rank by best or total; ties for first go to tie-break swings.
* Tournament: one swing per remaining player per round; lowest is eliminated; ties at the bottom
  trigger sudden-death swings (max 3, then earliest-best).
* Precision: per-round target (difficulty-dependent ranges), lowest accumulated difference wins.
* Party: per-round challenge (closest, beat previous, stay below, between, rhythm, best of two,
  consistency, double points, mystery); points 5/3/2.

Touch players can be ranked or listed as unranked (`allowTouchCompetitive`).

## Latency path

The phone emits `turn:impact` as soon as the acceleration peak has passed (the smoothed
magnitude drops under 70 % of the running peak), typically 20–60 ms after the peak. The server
relays it immediately to the TV, which starts the reaction animation and slap sound before the
full analysis. The full sample window follows (`turn:submit`), the server scores it and the TV
reveals the score. Clock offset (phone ↔ server) is estimated with an NTP-style ping burst.

## Web app

* `/tv`: `TvApp` owns the socket, the `CharacterStage` (2D illustrated characters, see
  docs/CHARACTER_ASSETS.md) and the `AudioEngine`. Quality tier is detected (`high`/`medium`/`low`/
  `compat`, override `?q=`; low tiers use 720p "lite" art), and the stage lowers its effects budget
  further if frames are slow.
* `/j/<CODE>`: `PhoneApp`: join, host approval wait, motion permission (iOS requires the request
  inside a tap), stillness + practice calibration, controller, touch fallback, host panel,
  wake lock, haptics.
* `/dev/motion`: diagnostics (live graph, detector state, features, local score preview,
  opt-in recording upload when `DIAGNOSTIC_RECORDING=true`).

## Privacy & security

Only motion sensors are used: no camera, microphone, location, contacts or photos. The server
sends `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Nicknames are sanitised
(control/invisible characters removed, length capped). Raw motion windows are scored in memory
and discarded. No accounts and no analytics.
