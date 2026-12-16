# Character assets

## What ships today (placeholder quality)

Three fictional adult characters, generated procedurally by `scripts/characters/`:

| | Luna | Valentina | Kira |
| --- | --- | --- | --- |
| Age (fictional) | 27 | 31 | 29 |
| Look | blonde, long straight hair, blue eyes | brunette, long wavy hair, brown eyes, red lips | copper-red ponytail, green eyes, freckles |
| Outfit | sporty bandeau bikini top + full-coverage bikini bottom (beach) | satin cami top, high-rise jeans with stitched pockets, platform boots | sports top with racerback, leggings with side stripes, sneakers |
| Personality / idle | playful, bouncy | sarcastic, cool | competitive, warm-up stretches |
| Stage | tropical beach at sunset | neon city rooftop | sports arena |

All three remain fully clothed in every animation. Reactions are comedic (bounce, look back
over the shoulder, laugh/pout); there is no injury, redness, bruising or distress.

They are honestly **not commercial-grade**: faces are simple and doll-like, hands are paddles,
clothes are shells on the body (no cloth simulation), hair is a sculpted mass.

## Pipeline

```
anatomy.ts  parametric body + face SDF (ellipsoids, round cones, smooth unions) and skeleton
defs.ts     per-character parameters: proportions, garments (SDF shells), hair, colours
build.ts    narrow-band Surface Nets meshing -> meshoptimizer simplification -> SDF normals
            -> proximity skin weights (arm weights excluded from torso/garments)
            -> eyes, lids, brows, mouth as separate meshes -> custom glTF 2.0 writer
```

`npx tsx scripts/characters/build.ts [id]` writes `apps/web/public/assets/characters/<id>/<id>.glb`
(~3.5–4 MB, ~60–80k triangles) and `<id>-low.glb` (~1.1–1.3 MB). Materials are applied at runtime
(`apps/web/src/stage/materials.ts`): skin, hair strands, denim twill and topstitching, satin,
swim print, knit, leather, iris texture, all computed in shaders from bind-pose positions.

## Skeleton contract

Bones (all bind-posed with identity rotation): `root, hips, spine, chest, neck, head, jaw,
eyeL/R, lidL/R, browL/R, mouthL/R, clavicleL/R, upperArmL/R, foreArmL/R, handL/R, thighL/R,
shinL/R, footL/R, toeL/R, gluteL/R` and either `hair1..3` (long hair) or `pony1..3`.
Characters face +Z, Y up, metres, feet at y = 0 (`scene.extras.groundOffset` shifts them up).
Mesh `extras.material` names the runtime material.

## Animation

`apps/web/src/stage/rig.ts` animates everything procedurally: layered idles per personality,
breathing, weight shifts, blinking, saccades, look-at, expressions (jaw, mouth corners, brows,
lids), select wave, ready pose (turned away, looking back), victory, cheer, elimination shrug,
and hit reactions driven by damped springs (hips, glute bones with ±1.2 cm clamp, hair chain,
body lean). Intensity follows the score category.

## Replacing with professional models

1. Model/rig in Blender (or buy/commission with commercial rights), keeping the bone names
   above or extending `rig.ts`.
2. Export glTF binary, Y-up, +Z forward, with a high and a low LOD.
3. Either keep runtime materials (set `extras.material`) or ship PBR textures and skip
   `materials.byName` for those meshes.
4. Re-render sprites (`scripts/render-sprites.ts`) for compatibility mode.
5. Keep the content rules: fictional adults, fully clothed, no nudity or explicit content.
