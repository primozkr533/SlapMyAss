# Character assets

## The characters

Three fictional adult characters, professionally illustrated for this game (2D, transparent
backgrounds). These illustrations are the approved designs: the renderer never redraws, filters
or deforms them; it only positions, scales and lights them.

| | Luna | Valentina | Kira |
| --- | --- | --- | --- |
| Age (fictional) | 27 | 31 | 29 |
| Look | blonde, red swimwear | brunette, white tank top, denim jeans | redhead, green sports top, black leggings |
| Stage colours | warm red, coral, gold | electric blue, violet | emerald, turquoise |
| Lobby slot | left | centre | right |

All poses are fully clothed. Reactions are comedic (look back, wave, cheer); no injury or distress.

## Files

```
apps/web/public/assets/characters/
  manifest.json                    character -> pose -> URL (the renderer loads this)
  <id>/idle.webp                   front, relaxed            1440 x 2160, ~200 KB
  <id>/selected.webp               front, waving / winking (selection, winner screen)
  <id>/back.webp                   rear view (gameplay)
  <id>/reaction-soft.webp          rear, looking back unimpressed     (0-399)
  <id>/reaction-medium.webp        rear, waving over the shoulder     (400-699)
  <id>/reaction-strong.webp        rear, both arms up                  (700-999, + legendary FX >= 950)
  <id>/lite/*.webp                 720 x 1080 variants for low-memory TVs (?q=low)
  <id>/thumb/*.webp                240 x 360 phone thumbnails
assets-original/characters/<id>/*.png   1664 x 2496 sources (never loaded at runtime)
```

`lite/` and `thumb/` are derived by `python3 -I scripts/character-art/analyze.py` (Pillow + numpy).

## Alignment (no jumping between poses)

The illustrations were generated one by one, so their position inside the canvas can differ a
little. `scripts/character-art/analyze.py` reads every alpha channel and writes
`apps/web/src/characters/alignment.generated.ts`:

* baseline (soles), leg centre, head top, height, bbox per pose;
* poses are grouped (front: idle/selected; rear: back + reactions). Inside a group the hip band is
  registered against the group reference by luminance (arms ignored) and the residual offset is
  stored. Result today: everything is pixel-registered except Kira's three reactions (-8, +8 px),
  which the renderer compensates;
* a per-group scale so front and rear poses have the same apparent height (within 1.5%).

The renderer places every pose by its anchor, in "figure units" (0 = top of head, 1 = soles), so
camera framings are resolution-independent. Source images are never cropped or modified.

Re-run the script after replacing any image. Unit tests (`apps/web/src/characters/characters.test.ts`)
check the manifest, that every file and variant exists, and that heights/residuals stay in bounds.

## Rendering

`apps/web/src/characters/`:

| File | Role |
| --- | --- |
| `CharacterStage.ts` | The TV stage: DOM image layers (GPU transforms), lights, camera, choreography (GSAP) |
| `machine.ts` | Presentation state machine: IDLE, HIGHLIGHTED, SELECTED, DIMMED, ENTERING_GAME, GAME_IDLE, REACTION_SOFT/MEDIUM/STRONG/LEGENDARY, RETURNING_TO_IDLE, CELEBRATION, HIDDEN; score -> tier |
| `assets.ts` | Manifest loading (with built-in fallback), decode-before-show, pose fallbacks, texture release |
| `config.ts` | Art direction per character: colours, idle timing, gameplay and reaction camera framings, lobby slots |
| `fx.ts` | Canvas particles: ambient motes, sparks, stars, rings, golden dust, confetti |
| `bake.ts` | Light rays, halo, beams, bokeh pre-rendered into canvases (cheap on TV GPUs) |

The renderer knows nothing about rooms: `TvApp` maps game events to `setLobbyFocus`, `setView`,
`impact` (instant, on the motion event) and `react(score, attemptId)` (authoritative score; one
reaction per attempt).

Memory: a full image decodes to 12.4 MB. The lobby keeps the 6 front poses decoded plus the rear set
of the host's current pick; gameplay keeps only the selected character (6 images); other characters
are released and re-decoded when returning to the lobby. Low tier uses `lite/` (3.1 MB each).

`/dev/stage` is a character lab: `?char=kira&view=gameplay&react=999&focus=none&q=low&ui=0`.

## Adding a character

1. Add the six WebP poses under `apps/web/public/assets/characters/<id>/` and list them in `manifest.json`.
2. Run `python3 -I scripts/character-art/analyze.py`.
3. Add a `LOOKS` entry (colours, framings) and a lobby slot in `config.ts`, and the manifest entry in
   `packages/shared/src/characters.ts` (name, tagline, palette, voice pack).
