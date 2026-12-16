# SLAP MY ASS

A multiplayer party game for Smart TVs. The TV shows the stage and the leaderboard; up to
10 players per TV use their smartphones as motion controllers and take turns swinging
through empty air. The server turns each swing into an arcade score from 000 to 999.

Adults only (18+). The three characters are fictional adults (27–31), fully clothed, and the
tone is comedic game show: no nudity, no injuries, no distress, no real people. Free to play:
no accounts, no payments, no ads.

> **Status (v1, branch `claude/v1`).** The game is fully playable end to end. Some assets are
> **placeholder quality**: the 3D characters are procedurally generated (stylised, not
> commercial-grade sculpts) and sound effects/music are synthesized in the browser. Motion
> control has been tested with simulated sensor data only. **No physical phone or TV has been
> tested yet.** See [Current limitations](#current-limitations).

## Quick start

```bash
corepack enable            # pnpm 10
pnpm install
pnpm dev                   # web on :5173 (Vite), game server on :3000
```

* TV: open `http://localhost:5173/tv` (or `/demo` for the self-running demo).
* Phone: scan the QR code on the TV. Motion sensors on phones require **HTTPS**: see
  [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#testing-on-real-phones-on-your-lan) for a LAN HTTPS setup.
* Desktop testing without a phone: `http://localhost:5173/j/<CODE>?sim=1` simulates the motion
  sensors (buttons for weak / medium / strong / precise / shaking swings).

Production build: `pnpm build && pnpm start` (one Node process serves the web app, API and
Socket.IO on `PORT`, default 3000). Docker: `docker compose up --build`.

## How to play

1. Open `/tv` on the TV browser. A QR code and a 6-character room code appear.
2. The first phone to join becomes the **Host**. Everyone else waits until the Host lets them in.
3. Each player enables motion (or picks touch controls), holds still for a second and does
   one practice swing (calibration).
4. The Host picks the character (Luna, Valentina, Kira), the mode and the number of attempts,
   then starts the game.
5. On your turn: the TV counts down, shows **SWING!**, you do one short controlled swing
   through the air. The character reacts instantly; the score follows.

Modes: **Classic** (best or total score), **Tournament** (lowest score is eliminated each round,
sudden-death tie-breaks), **Precision** (hit a target score), **Party** (random challenges like
"stay below 400" or "swing on the 4th beat").

Score categories: Butterfly touch (0–199), Rookie (200–399), Nice slap (400–599),
Heavy hitter (600–799), Slap master (800–949), Legendary (950–999), Perfect 999.

## Repository layout

```
apps/server            Fastify + Socket.IO game server, rooms, persistence (Drizzle/Postgres)
apps/web               React + Three.js client: TV screen, phone controller, diagnostics
packages/shared        Protocol (zod), types, constants, i18n (EN/SL/IT), character + voice manifests
packages/motion-engine Sensor normalisation, gesture analysis, live detector, calibration, fixtures
packages/scoring-engine Deterministic 0–999 scoring model (motion + touch)
packages/game-engine   Pure game state machine: modes, turns, tie-breaks, leaderboard
scripts/characters     Procedural character generator (SDF -> skinned GLB)
scripts/               Voice rendering, sprite rendering, load test, dev/QA tools
e2e/                   Playwright end-to-end scenarios
docs/                  Architecture, engines, assets, deployment, testing, licences
```

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` / `pnpm dev:https` | Dev servers (HTTPS variant for LAN phone testing) |
| `pnpm build` / `pnpm start` | Production build / run |
| `pnpm typecheck` · `pnpm lint` | TypeScript, ESLint |
| `pnpm test:unit` · `pnpm test:integration` | Vitest (119 unit, 29 integration tests) |
| `pnpm test:e2e` | Playwright scenarios (needs `pnpm build`) |
| `pnpm loadtest -- --url http://localhost:3000` | 10 rooms × 10 controllers load test |
| `pnpm db:migrate` | Apply Postgres migrations (also automatic on start) |
| `npx tsx scripts/characters/build.ts` | Regenerate the character GLBs |
| `npx tsx scripts/build-voices.ts` | Re-render voice packs (Piper TTS) |
| `npx tsx scripts/render-sprites.ts` | Re-render compatibility-mode sprites |

Routes: `/tv`, `/demo`, `/j/<CODE>` (phone), `/join`, `/dev/motion` (sensor diagnostics),
`/dev/stage` (character viewer), `/api/health`, `/api/metrics`.

## Documentation

* [Architecture](docs/ARCHITECTURE.md)
* [Motion engine](docs/MOTION_ENGINE.md) and [Scoring engine](docs/SCORING_ENGINE.md)
* [Character assets](docs/CHARACTER_ASSETS.md) and [Asset licences](docs/ASSET_LICENSES.md)
* [Deployment](docs/DEPLOYMENT.md) (Railway, Docker, VPS, HTTPS)
* [Testing](docs/TESTING.md) (unit, integration, E2E, load test results, physical device plan)
* [Implementation checklist](IMPLEMENTATION_CHECKLIST.md)

## Current limitations

* **Characters are procedural placeholders.** They are rigged, animated and readable on a TV,
  but stylised and simple (doll-like faces, paddle hands, no cloth simulation). Replacing them
  with professionally made models only requires new GLBs with the same skeleton; see
  [docs/CHARACTER_ASSETS.md](docs/CHARACTER_ASSETS.md).
* **Audio is functional, not final.** SFX and music are synthesized in Web Audio. Voices are
  offline TTS (Piper, LibriTTS voice) in English; Slovenian and Italian UI is translated but
  the character voices stay English (speech is skipped for SL/IT).
* **No physical device testing yet.** The motion pipeline is verified against synthetic sensor
  traces and simulated controllers. Thresholds will very likely need tuning on real iPhones and
  Android phones; `/dev/motion` exists for that. Smart TV browsers (Tizen, webOS, Android TV)
  are untested; a non-WebGL compatibility mode exists for weak TVs.
