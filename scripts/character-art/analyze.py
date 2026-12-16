#!/usr/bin/env python3
"""
Character art analysis and derived-variant builder.

Reads the production WebP character illustrations (apps/web/public/assets/characters/<id>/*.webp),
measures the visible alpha silhouette of every pose and writes render-time alignment data to
apps/web/src/characters/alignment.generated.ts. Source images are never modified or cropped.

It also writes two derived, downscaled variants per pose (from the high-resolution PNG sources in
assets-original/ when present, else from the WebP):
  <id>/lite/<pose>.webp   720 x 1080  - low-memory Smart TVs (4x less decoded texture memory)
  <id>/thumb/<pose>.webp  240 x 360   - phone controller thumbnails

Anchors (all in source pixels of the 1440 x 2160 canvas):
  baseline   lowest opaque row (soles of the feet)
  cx         horizontal centre of the legs (centroid of the lower-leg band); arms never reach it
  headTop    first opaque row inside the central column (raised arms are ignored)
  height     baseline - headTop
  hipY       row of the widest hip/seat silhouette between 44% and 60% of the height (central column)
Poses are grouped (front: idle/selected, rear: back/reaction-*). Inside a group the images share
nearly the same registration, so instead of re-centring each one (which would make noise visible) we
register the hip band (luminance, central column) against the group reference and store the small
residual (dx, dy). The hips are the gameplay focus, so that is where pose swaps must not jump.

Usage: python3 -I scripts/character-art/analyze.py [--no-variants]
Requires Pillow and numpy.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PUB = ROOT / 'apps/web/public'
ART = PUB / 'assets/characters'
SRC = ROOT / 'assets-original/characters'
OUT = ROOT / 'apps/web/src/characters/alignment.generated.ts'

POSE_KEYS = {
    'idle': 'idle',
    'selected': 'selected',
    'back': 'back',
    'reactionSoft': 'reaction-soft',
    'reactionMedium': 'reaction-medium',
    'reactionStrong': 'reaction-strong',
}
GROUPS = {'front': ['idle', 'selected'], 'rear': ['back', 'reactionSoft', 'reactionMedium', 'reactionStrong']}
ALPHA = 128


def measure(a: np.ndarray) -> dict:
    h, w = a.shape
    m = a > ALPHA
    ys, xs = np.where(m)
    baseline = int(ys.max())
    top_any = int(ys.min())
    # Lower-leg band: 72%..92% of the way down the silhouette.
    y0 = int(top_any + (baseline - top_any) * 0.72)
    y1 = int(top_any + (baseline - top_any) * 0.92)
    _, bx = np.where(m[y0:y1])
    cx = float(bx.mean())
    col = m[:, int(cx - w * 0.15): int(cx + w * 0.15)]
    head_top = int(np.where(col.any(axis=1))[0].min())
    height = baseline - head_top
    # Hip / seat: widest run of the central column (+-20% width) between 44% and 60% of the height.
    c0, c1 = int(cx - w * 0.2), int(cx + w * 0.2)
    best, hip = -1, head_top + int(height * 0.52)
    for y in range(head_top + int(height * 0.44), head_top + int(height * 0.60)):
        row = np.where(m[y, c0:c1])[0]
        if len(row) and row.max() - row.min() > best:
            best, hip = int(row.max() - row.min()), y
    left, right = int(xs.min()), int(xs.max())
    return {
        'baseline': baseline, 'cx': round(cx, 1), 'headTop': head_top, 'height': height,
        'hipY': hip, 'bbox': [left, top_any, right, baseline],
    }


def focus_shift(ref: np.ndarray, img: np.ndarray, meas: dict, r: int = 20) -> tuple[int, int]:
    """Integer (dx, dy) that best registers img onto ref around the hips (the gameplay focus).

    Uses luminance in a central column so the arms, which differ between poses, are ignored.
    Coarse 2 px search, then a 1 px refinement.
    """
    y0 = int(meas['headTop'] + meas['height'] * 0.40)
    y1 = int(meas['headTop'] + meas['height'] * 0.62)
    x0, x1 = int(meas['cx'] - 170), int(meas['cx'] + 170)
    R = ref[y0:y1, x0:x1]

    def cost(dx: int, dy: int) -> float:
        return float(np.abs(R - img[y0 + dy:y1 + dy, x0 + dx:x1 + dx]).mean())

    best = min(((cost(dx, dy), dx, dy) for dy in range(-r, r + 1, 2) for dx in range(-r, r + 1, 2)))
    _, bx, by = best
    best = min(((cost(dx, dy), dx, dy) for dy in range(by - 1, by + 2) for dx in range(bx - 1, bx + 2)))
    return best[1], best[2]


def build_variants(cid: str, file: str) -> None:
    src = SRC / cid / f'{file}.png'
    im = Image.open(src if src.exists() else ART / cid / f'{file}.webp').convert('RGBA')
    for sub, size, q in (('lite', (720, 1080), 84), ('thumb', (240, 360), 80)):
        d = ART / cid / sub
        d.mkdir(exist_ok=True)
        im.resize(size, Image.LANCZOS).save(d / f'{file}.webp', 'WEBP', quality=q, method=6)


def main() -> None:
    variants = '--no-variants' not in sys.argv
    manifest = json.loads((ART / 'manifest.json').read_text())
    data = {}
    for ch in manifest['characters']:
        cid = ch['id']
        alphas, lumas, meas = {}, {}, {}
        size = None
        for key, file in POSE_KEYS.items():
            url = ch['assets'].get(key)
            if not url:
                continue
            im = Image.open(PUB / url.lstrip('/'))
            size = im.size
            rgba = im.convert('RGBA')
            alphas[key] = np.array(rgba.getchannel('A'))
            lumas[key] = np.array(rgba.convert('L'), dtype=np.float32)
            meas[key] = measure(alphas[key])
            if variants:
                build_variants(cid, Path(url).stem)
        ref_h = meas['back']['height'] if 'back' in meas else next(iter(meas.values()))['height']
        poses = {}
        for group, keys in GROUPS.items():
            keys = [k for k in keys if k in meas]
            if not keys:
                continue
            ref = keys[0]
            g_scale = max(0.97, min(1.03, ref_h / meas[ref]['height']))
            for k in keys:
                dx, dy = (0, 0) if k == ref else focus_shift(lumas[ref], lumas[k], meas[ref])
                m = meas[k]
                poses[k] = {
                    **m,
                    'group': group,
                    # Render-time anchor: the group reference anchor shifted by the registration residual.
                    'anchorX': round(meas[ref]['cx'] + dx, 1),
                    'anchorY': meas[ref]['baseline'] + dy,
                    'scale': round(g_scale, 4),
                    'residual': [dx, dy],
                }
        data[cid] = {'width': size[0], 'height': size[1], 'refHeight': ref_h, 'poses': poses}
        print(cid, {k: (v['residual'], v['scale']) for k, v in poses.items()})
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        '// Generated by scripts/character-art/analyze.py from the character WebP alpha channels. Do not edit.\n'
        "import type { CharacterAlignment } from './types';\n\n"
        f'export const ALIGNMENT: Record<string, CharacterAlignment> = {json.dumps(data, indent=2)};\n'
    )
    print('wrote', OUT.relative_to(ROOT))


if __name__ == '__main__':
    main()
