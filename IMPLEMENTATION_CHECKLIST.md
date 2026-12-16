# Implementation checklist

Legend: ✅ done and tested · 🟡 done, placeholder quality or only verified in simulation · ⬜ not done

## Platform
- ✅ pnpm monorepo, strict TypeScript, ESLint, shared protocol validated with zod
- ✅ Single-process server: static web app + API + Socket.IO
- ✅ PostgreSQL persistence with Drizzle migrations (optional; in-memory fallback)
- ✅ Dockerfile, docker-compose (app + Postgres), railway.json, .env.example
- ✅ GitHub Actions CI: typecheck, lint, unit, integration, build, migrations, E2E, Docker build
- ✅ Docs: README, ARCHITECTURE, MOTION_ENGINE, SCORING_ENGINE, CHARACTER_ASSETS, DEPLOYMENT, TESTING, ASSET_LICENSES

## Rooms & players
- ✅ TV creates room: QR code, 6-character code, join URL
- ✅ ≥10 isolated rooms per server (tested 10 × 10 concurrently; limit `MAX_ROOMS`, default 500)
- ✅ 1–10 players per room; 11th rejected; lock room
- ✅ First joiner becomes Host atomically; host transfer (manual and after 30 s disconnect)
- ✅ Host approves / declines / removes players
- ✅ Nickname sanitising and de-duplication, 12 avatars, 18+ confirmation
- ✅ Reconnection: phone refresh, network drop, duplicate tab, TV refresh
- ✅ Rate limiting and payload limits

## Game
- ✅ Modes: Classic (best/total), Tournament (eliminations, sudden death), Precision (targets, difficulty), Party (10 challenges)
- ✅ Attempts 1/3/5/10, turn time 8–30 s, rounds 3/5/7
- ✅ Server-authoritative scoring 0–999, categories, personal best, room record, legendary/perfect events
- ✅ Attempt security: single-use ids, active player only, false-start and late rejection
- ✅ Pause / resume / skip / restart / rematch / new game / reset scores / end session
- ✅ Touch players ranked or unranked (host setting)
- ✅ Demo mode (`/demo`) and demo players (bots)

## Motion
- ✅ DeviceMotion input, iOS permission request in a user gesture, sensor probe
- ✅ Stillness + practice calibration, bounded sensitivity (±6 %)
- ✅ Gesture analysis with rejection reasons; low-latency impact event
- ✅ Touch fallback controller
- ✅ Diagnostics screen `/dev/motion` with opt-in recording upload
- 🟡 Thresholds tuned on synthetic traces only. **Needs real-device tuning**

## TV presentation
- ✅ 2D character stage with the illustrated characters: per-character stage lighting, spotlights, particles, camera framing
- ✅ Lobby (QR, code, players, host badge, character lineup, mode), gameplay HUD, countdown, GO, timer bar
- ✅ Instant reaction on impact, score count-up, category, badges, leaderboard, round summary, winner screen with stats and confetti
- ✅ Quality tiers (high/medium/low/compat): full or lite (720p) art, effects budget adapts to frame time; no WebGL required
- ✅ 720p–4K layout scaling, overscan-safe margins, reduced-motion support
- ✅ i18n EN / SL / IT (UI)
- ✅ Characters: professionally illustrated Luna, Valentina, Kira (6 poses each), per-pose alignment, selection sequence, game-entry transition, score reactions soft/medium/strong/legendary/999
- ⬜ Share card / downloadable result image

## Phone
- ✅ Join, waiting for approval, setup, calibration, ready, my turn, swing, result, spectator view, finished
- ✅ Host panel: requests, players, character previews, all settings, game flow, TV audio and language
- ✅ Wake lock, haptics (where supported), sensor-lost recovery
- ✅ Session restore after refresh

## Audio
- ✅ Audio unlock banner (OK button / click), volume and toggles from the host phone
- 🟡 Music and SFX synthesized in Web Audio (functional, not produced audio)
- 🟡 Voice lines: 96 lines, offline TTS (Piper + LibriTTS voices, English only)

## Testing
- ✅ 119 unit + 29 integration tests
- ✅ Playwright E2E scenarios 1–5 + demo
- ✅ Load test 10 rooms × 10 controllers (0 errors)
- ✅ Visual QA screenshots at TV and phone sizes
- ⬜ Physical phones and Smart TVs (see docs/TESTING.md for the plan)

## Before public launch (your steps)
- ⬜ Create the hosting project (Railway or VPS) and domain; set `PUBLIC_URL`
- ⬜ Test on real phones and TVs; tune motion thresholds with `/dev/motion` recordings
- ⬜ Voice acting (current voices: Piper TTS placeholders)
- ⬜ Add a credits/about page with the LibriTTS attribution (docs/ASSET_LICENSES.md)
- ⬜ Legal pages (terms, privacy notice) for a public adults-only game
