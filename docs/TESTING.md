# Testing

| Layer | Command | Count | Status (2026-12-16) |
| --- | --- | --- | --- |
| Type check | `pnpm typecheck` | all packages | passing |
| Lint | `pnpm lint` | ESLint (TS + React hooks) | passing |
| Unit | `pnpm test:unit` | 119 tests | passing |
| Integration | `pnpm test:integration` | 29 tests (real Fastify + Socket.IO server, socket clients) | passing |
| E2E | `pnpm build && pnpm test:e2e` | 6 Playwright scenarios (TV + phone browsers) | passing |
| Load | `pnpm loadtest` | 10 rooms × 10 controllers | passing (results below) |
| Postgres | migrations + persisted games | manual run against PostgreSQL 16 | passing |
| Docker | image build + run against Postgres | manual | passing |

CI (`.github/workflows/ci.yml`) runs typecheck, lint, unit, integration, build, a Postgres
migration smoke test, the E2E suite and a Docker build on every push and pull request.

## Unit tests

* Motion engine: fixture classification (controlled swings accepted; shaking, handling,
  walking, false starts and insufficient data rejected), consistent features across sampling
  frequencies, gravity-derived linear acceleration, missing rotation / null / non-finite values,
  determinism, wire format, saturation; detector state machine with early impact event,
  no attempts while not armed, deadline, one attempt per arm, practice gestures; calibration
  baseline and the ±6 % sensitivity bound.
* Scoring: determinism, range 0–999, monotonic sweet-spot behaviour, wild swings scoring lower
  than controlled ones, 999 reachable, sensitivity clamp, touch scoring.
* Game engine: all four modes, attempts, rank-by-total, tie-breaks, tournament eliminations
  and sudden death, precision differences, party challenges and points, pause/resume, skip,
  disconnect grace, unranked touch players.

## Integration tests (`apps/server/test`)

Room isolation, atomic first-joiner host, approval/decline/remove, 10-player limit, locked
rooms, nickname sanitising and uniqueness, rate limits, host transfer after disconnect, TV
reclaiming its room, session resume and duplicate sessions, attempt security (wrong player,
stale/used attempt ids, false starts, shaking), all modes end to end, pause, skip, bots, demo
room. Server timings are scaled with `GAME_TIMING_SCALE` to keep the suite fast.

## End-to-end scenarios (`e2e/scenarios.spec.ts`)

Real browsers: a TV page (WebGL via SwiftShader) plus phone pages (390×844, touch). Phones use
simulated motion sensors (`?sim=1`), which run the real detector and send real sample windows.

1. Classic game: host joins and calibrates, second player waits, host approves, second player
   uses touch, host changes attempts/character, game is played to the winner screen, rematch.
2. Ten-player tournament: host + 9 demo players, eliminations each round, winner.
3. Precision mode with target, then Party mode with challenges.
4. Reconnects: phone refresh mid-game restores the player, TV refresh reclaims the room,
   a duplicate tab takes over the session, game finishes.
5. Device without motion events: probe fails, touch fallback is offered and used.
6. Demo mode runs unattended through turns and score reveals.

## Load test (`scripts/loadtest.ts`)

Production build, in-memory store, real game timing, one machine (client and server on the
same host). 10 rooms × (1 TV + 10 controllers) = 110 WebSocket clients, Classic mode, 1 attempt
each, every controller sending an impact event and a full synthetic sensor window.

| Metric | Result |
| --- | --- |
| Rooms finished | 10 / 10 |
| Attempts scored | 160 (100 regular + tie-break swings) |
| Errors | 0 |
| Join ack | p50 1.3 ms · p95 6.3 ms · max 13.6 ms |
| Impact ack | p50 0.9 ms · p95 1.5 ms · max 2.6 ms |
| Submit ack (full server-side analysis + scoring) | p50 1.3 ms · p95 2.1 ms · max 4.2 ms |
| Server processing of an attempt | p50 0.2 ms · p99 0.9 ms |
| `room:state` broadcast delay | p50 1 ms · p95 3 ms · max 9 ms |
| Server memory (RSS) | peak 130 MB |
| Server CPU | average 2.3 %, peak 18 % of one core |
| Duration | 203 s |

These are loopback numbers: they show server headroom, not real-world network latency.

## Latency budget (design target vs measured)

| Stage | Target | Measured where |
| --- | --- | --- |
| Phone peak → impact event | 20–60 ms | synthetic traces (detector) |
| Phone → server | network RTT/2 (LAN 5–30 ms) | `/api/metrics` `phoneToServer` |
| Server processing | < 5 ms | load test: p99 0.9 ms |
| Server → TV first frame | network + ≤ 1 frame | `/api/metrics` `tvRender`, `peakToTvRender` |

The TV and phones report their measurements to `/api/metrics`, so real numbers appear as soon
as real devices play.

## Visual QA

Screenshots were taken with headless Chrome at TV sizes 1280×720, 1920×1080, 3840×2160 and phone
sizes 360×800 and 390×844 (`scripts/dev/flow.ts`, `scripts/dev/shot.ts`), reviewed and fixed
over several passes (lobby layout, lighting in the rear gameplay view, sound banner position,
skinning of garments during arm movement, face details).

## Physical devices: NOT tested yet

No real phone or TV has been used. Before launch:

1. Deploy to an HTTPS URL (or LAN HTTPS, see DEPLOYMENT.md).
2. Phones: iPhone (Safari, iOS 16+), Android (Chrome) at least one mid-range and one budget
   device. Check the permission prompt, calibration, swing detection, false-start handling,
   touch fallback, wake lock, rejoin after locking the screen.
3. Record 20+ swings per device on `/dev/motion` with `DIAGNOSTIC_RECORDING=true`, compare
   scores of weak / normal / controlled swings, and tune thresholds if needed.
4. TVs: Samsung Tizen, LG webOS, Android TV / Google TV, Fire TV browser. Check WebGL tier,
   frame rate, remote-control "OK" to enable sound, overscan and text legibility from 3 m.
5. Watch `/api/metrics` latencies during these sessions.
