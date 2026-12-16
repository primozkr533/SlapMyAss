# Asset licences and provenance

Everything shipped in this repository was either written for this project or comes from a
source whose licence allows commercial use. No commercial assets or paid services were used.

| Asset | Location | Origin | Licence / status |
| --- | --- | --- | --- |
| Illustrated characters Luna, Valentina, Kira (6 poses each, WebP + PNG sources) | `apps/web/public/assets/characters/<id>/`, `assets-original/characters/` | Supplied by the project owner | Project-owned |
| Derived `lite/` and `thumb/` images | `apps/web/public/assets/characters/<id>/{lite,thumb}/` | Downscaled by `scripts/character-art/analyze.py` | Project-owned |
| Stage lighting, effects, comic bursts, crown, trophy | `apps/web/src/characters/`, `apps/web/src/tv/` | Code (CSS, Canvas 2D, inline SVG) | Project-owned |
| Character voice lines (96 MP3) | `apps/web/public/assets/audio/voices/` | Rendered offline with Piper TTS using the `en_US-libritts-high` voice (LibriTTS speakers 12, 228, 396) | Voice model trained on **LibriTTS, CC BY 4.0** (Zen et al., 2019, http://www.openslr.org/60/). **Attribution required** (see below). Synthetic voices, not real people |
| Sound effects and music | `apps/web/src/audio/engine.ts` | Synthesized at runtime with Web Audio | Project-owned. Functional placeholder quality |
| Logo / wordmark, avatar icons, favicon | `apps/web/src/ui/`, `apps/web/public/favicon.svg` | Drawn in code (SVG) | Project-owned |
| Fonts: Anton, Archivo | npm `@fontsource/anton`, `@fontsource-variable/archivo` | Google Fonts | SIL Open Font License 1.1 |

## Tools (not shipped)

* **Piper TTS** (`piper-tts` 1.9, GPL-3.0-or-later) was used offline to render the voice files.
  The program is not distributed with the game; its audio output is not covered by the GPL.

## Runtime libraries (selection)

three.js (MIT), React (MIT), Socket.IO (MIT), Fastify (MIT), Drizzle ORM (Apache-2.0),
zod (MIT), qrcode (MIT), Tailwind CSS (MIT), GSAP (Standard "no charge" licence, free for
commercial use: https://gsap.com/standard-license).

## Required attribution

Add to the game's credits/about page before public launch:

> Character voices synthesized with Piper using a voice model trained on the LibriTTS corpus
> (CC BY 4.0, Heiga Zen et al., http://www.openslr.org/60/).

## Replacing placeholders

* Characters: see [CHARACTER_ASSETS.md](CHARACTER_ASSETS.md). Commission or license models with
  rights for commercial use and modification; keep the skeleton names.
* Voices: record or license per-character voice packs; drop MP3s into the voice folders and
  regenerate `manifest.json` (format: `{ character: { cue: [{ id, file, text }] } }`).
* Music/SFX: replace `AudioEngine.play()` cases with sample playback; keep the cue names.
