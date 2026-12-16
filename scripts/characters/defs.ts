import type { Body, BodyParams } from './anatomy.js';
import type { Joint } from './glb.js';
import { ellipsoid, roundBox, roundCone, smax, smin, union, type Box, type SdfNode, type V3 } from './sdf.js';

export type RGB = [number, number, number];

export interface PartDef {
  name: string;
  sdf: SdfNode;
  box: Box;
  tris: number;
  resolution?: number;
  simplifyError?: number;
  color?: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => RGB;
  /** Returns true when a body-surface point is hidden under this part (body triangles are culled). */
  covers?: (x: number, y: number, z: number) => boolean;
  weights?: (x: number, y: number, z: number) => [string, number][] | null;
  extras?: Record<string, unknown>;
}

export interface CharacterDef {
  id: 'luna' | 'valentina' | 'kira';
  body: BodyParams;
  hairStyle: 'long' | 'ponytail';
  groundOffset: number;
  face: { skin: RGB; liner: RGB; brow: RGB; eyeTilt: number };
  parts(body: Body, joints: Joint[]): PartDef[];
}

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const hash = (x: number, y: number, z: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};

/** Wraps a function authored in 1.70 m base coordinates for a figure of height h. */
function scaled<T>(h: number, f: (x: number, y: number, z: number) => T): (x: number, y: number, z: number) => T {
  const k = 1.7 / h;
  return (x, y, z) => f(x * k, y * k, z * k);
}

function box(h: number, min: V3, max: V3): Box {
  const k = h / 1.7;
  return { min: [min[0] * k, min[1] * k, min[2] * k], max: [max[0] * k, max[1] * k, max[2] * k] };
}

/** Garment = body surface offset outward by `thickness`, kept only inside `mask` (negative inside). */
function garment(base: SdfNode, h: number, thickness: (x: number, y: number, z: number) => number, mask: (x: number, y: number, z: number) => number, extra?: SdfNode): SdfNode {
  const k = h / 1.7;
  const t = scaled(h, thickness);
  const m = scaled(h, mask);
  return {
    box: base.box,
    eval(x, y, z) {
      let d = smax(base.eval(x, y, z) - t(x, y, z) * k, m(x, y, z) * k, 0.003 * k);
      if (extra) d = smin(d, extra.eval(x, y, z), 0.004 * k);
      return d;
    },
  };
}

function skinColor(body: Body, base: RGB, lips: RGB, blush: RGB, freckles: boolean) {
  const a = body.anchors;
  return (x: number, y: number, z: number): RGB => {
    let c = base;
    // Subtle warmth on knees/elbows/hands and a slightly lighter torso.
    const warm = smooth(0.06, 0.0, Math.abs(y - 0.5)) * 0.25 + (Math.abs(x) > 0.2 ? 0.12 : 0);
    c = mix(c, [base[0] * 1.02, base[1] * 0.9, base[2] * 0.86], warm);
    for (const ck of [a.cheekL!, a.cheekR!]) {
      const d = Math.hypot(x - ck[0], (y - ck[1]) * 1.3, z - ck[2]);
      c = mix(c, blush, smooth(0.026, 0.0, d) * 0.55);
    }
    const ul = a.upperLip!, ll = a.lowerLip!;
    const lipD = Math.min(
      Math.hypot((x - ul[0]) / 0.0155, (y - ul[1]) / 0.0052, (z - ul[2]) / 0.011),
      Math.hypot((x - ll[0]) / 0.014, (y - ll[1]) / 0.006, (z - ll[2]) / 0.011),
    );
    c = mix(c, lips, smooth(1.12, 0.92, lipD));
    if (freckles) {
      const n = a.nose!;
      const fd = Math.hypot((x - n[0]) / 0.07, (y - n[1] - 0.004) / 0.03);
      if (fd < 1 && z > 0.06 && hash(Math.round(x * 330), Math.round(y * 330), 7) > 0.8) c = mix(c, [base[0] * 0.86, base[1] * 0.7, base[2] * 0.6], 0.55 * (1 - fd));
    }
    return c;
  };
}

function hairColor(root: RGB, mid: RGB, tip: RGB, topY: number, bottomY: number, streak = 0.08) {
  return (x: number, y: number, z: number): RGB => {
    const t = clamp01((topY - y) / (topY - bottomY));
    let c = t < 0.25 ? mix(root, mid, t / 0.25) : mix(mid, tip, (t - 0.25) / 0.75);
    const s = Math.sin(x * 260 + Math.sin(y * 18) * 3 + z * 40) * 0.5 + 0.5;
    c = mix(c, [c[0] * 1.18, c[1] * 1.16, c[2] * 1.12], s * streak * 2);
    return c;
  };
}

/** Hair cap around the cranium: everywhere except the face opening (and optionally the ears). */
function hairCap(body: Body, h: number, p: BodyParams, offset: number, opts: { hairlineY: number; faceW: number; earsVisible: boolean; partX?: number; volume?: number }): SdfNode {
  const head = p.head;
  const vol = opts.volume ?? 0;
  const k = h / 1.7;
  const part = opts.partX ?? 0;
  const mask = (x: number, y: number, z: number) => {
    // Face opening: negative inside. Hairline dips at the temples.
    const hl = opts.hairlineY - 0.032 * Math.pow(Math.min(1, Math.abs(x) / opts.faceW), 2) - 0.006 * Math.exp(-((x - part) ** 2) / 0.0004);
    const open = Math.max(Math.abs(x) - opts.faceW, y - hl, 1.48 - y, 0.004 - z);
    let m = -open;
    m = Math.max(m, 1.5 - y - 0.25 * Math.max(0, -z)); // cap reaches lower at the back
    if (opts.earsVisible) {
      const ear = Math.hypot((Math.abs(x) - 0.08) / 0.028, (y - 1.588) / 0.036, z / 0.03) - 1;
      m = Math.max(m, -ear * 0.03);
    }
    return m;
  };
  return {
    box: { min: [-0.13 * k, 1.45 * k, -0.15 * k], max: [0.13 * k, 1.78 * k, 0.13 * k] },
    eval(x, y, z) {
      const bx = x / k, by = y / k, bz = z / k;
      // Volume grows toward the crown and on the parted side.
      const off = offset / k + vol * (0.5 + 0.5 * Math.tanh((by - 1.6) * 30)) + 0.003 * Math.tanh((bx - part) * 40) * Math.sign(-part || 1) * 0;
      const cr = ellipsoid([0, 1.62, -0.008], [0.079 * head + off, 0.098 * head + off, 0.092 * head + off]).eval(bx, by, bz);
      const ang = Math.atan2(bx - part, bz + 0.02);
      const groove = 0.0015 * Math.sin(ang * 30 + Math.sin(by * 40) * 0.6) * Math.min(1, Math.abs(bx - part) * 60);
      return smax((cr - groove) * k, mask(bx, by, bz) * k, 0.007 * k);
    },
  };
}

/** Straps: a band of the garment shell wherever it crosses the (fat) path tubes. */
function strapBand(trunk: SdfNode, h: number, paths: V3[][], width: number, thickness: number): SdfNode {
  const k = h / 1.7;
  const tubes = union(
    paths.flatMap((pts) => pts.slice(1).map((b, i) => roundCone(pts[i]!.map((v) => v * k) as V3, b.map((v) => v * k) as V3, width * k, width * k))),
  );
  return {
    box: tubes.box,
    eval: (x, y, z) => smax(Math.abs(trunk.eval(x, y, z) - thickness * k) - thickness * 0.5 * k, tubes.eval(x, y, z), 0.002 * k),
  };
}

function carve(hair: SdfNode, body: SdfNode, gap: number): SdfNode {
  return { box: hair.box, eval: (x, y, z) => smax(hair.eval(x, y, z), -(body.eval(x, y, z) - gap), 0.004) };
}

function within(sdf: SdfNode, depth = 0.0018) {
  return (x: number, y: number, z: number) => sdf.eval(x, y, z) < -depth;
}

function hairWeights(h: number, joints: Joint[], chain: string[], headAboveY: number) {
  const k = h / 1.7;
  const pts = chain.map((c) => joints.find((j) => j.name === c)!.pos);
  return (x: number, y: number, z: number): [string, number][] => {
    if (y > headAboveY * k && z > -0.11 * k) return [['head', 1]];
    const out: [string, number][] = [['head', 0.5 / (Math.max(0, headAboveY * k - y) * 40 + 0.5)]];
    for (let i = 0; i < pts.length; i++) {
      const d = Math.hypot((x - pts[i]![0]) * 0.4, y - pts[i]![1], (z - pts[i]![2]) * 0.6);
      out.push([chain[i]!, 1 / (d * d * 400 + 0.05)]);
    }
    return out;
  };
}

// ==========================================================================================
// LUNA - tropical, playful. Long straight blonde hair, full-coverage sporty bikini, slides.

const lunaBody: BodyParams = {
  height: 1.68, shoulder: 0.98, chest: 1.0, bust: 1.02, waist: 0.98, hip: 1.03, glute: 1.04, thigh: 1.02, calf: 1.0, arm: 0.97,
  head: 1.0, jaw: 0.97, chin: 0.9, cheek: 1.12, nose: 0.92, noseLen: 0.9, lip: 1.05, lipW: 1.06, eye: 1.08, eyeSpacing: 1.0, browArch: 0.8, tone: 0.2,
};

const luna: CharacterDef = {
  id: 'luna',
  body: lunaBody,
  hairStyle: 'long',
  groundOffset: 0.024,
  face: { skin: [228, 176, 142], liner: [64, 40, 34], brow: [150, 110, 64], eyeTilt: 0.15 },
  parts(body, joints) {
    const h = lunaBody.height;
    const k = h / 1.7;
    const coral: RGB = [255, 92, 102];
    const teal: RGB = [38, 214, 196];
    // Bikini bottom: hipster cut, low-rise, full rear coverage.
    const bottomMask = (x: number, y: number, z: number) => {
      const top = y - (0.995 + 0.01 * smooth(0.02, -0.06, z) - 0.012 * smooth(0.04, 0.09, z));
      const legLine = 0.812 + 0.055 * smooth(-0.01, 0.07, z) + 0.02 * smooth(0.1, 0.16, Math.abs(x));
      return Math.max(top, legLine - y);
    };
    const bottom = garment(body.trunk, h, () => 0.0032, bottomMask);
    // Bikini top: sporty bandeau.
    const topMask = (x: number, y: number, z: number) => {
      const front = smooth(-0.02, 0.03, z);
      const top = y - (1.338 - 0.012 * (1 - front) - 0.006 * smooth(0.0, 0.03, Math.abs(x)) * front);
      const bot = 1.212 + 0.035 * (1 - front) - y;
      return Math.max(top, bot);
    };
    const topBase = garment(body.trunk, h, () => 0.0042, topMask);
    const top: SdfNode = topBase;
    const swimColor = (mask: (x: number, y: number, z: number) => number) =>
      scaled(h, (x, y, z): RGB => {
        const edge = mask(x, y, z);
        if (edge > -0.007) return teal;
        return coral;
      });
    // Hair: long, straight, side part.
    const cap = hairCap(body, h, lunaBody, 0.012 * k, { hairlineY: 1.672, faceW: 0.064, earsVisible: false, partX: -0.022, volume: 0.006 });
    const back = union(
      [
        ellipsoid([0, 1.565 * k, -0.07 * k], [0.095 * k, 0.08 * k, 0.07 * k]),
        ellipsoid([0, 1.47 * k, -0.112 * k], [0.104 * k, 0.08 * k, 0.045 * k]),
        ellipsoid([0, 1.37 * k, -0.13 * k], [0.108 * k, 0.085 * k, 0.034 * k]),
        ellipsoid([0, 1.27 * k, -0.135 * k], [0.1 * k, 0.07 * k, 0.03 * k]),
        ellipsoid([0, 1.2 * k, -0.132 * k], [0.082 * k, 0.045 * k, 0.026 * k]),
        // Long side curtains behind the jaw, falling onto the shoulders' back.
        ellipsoid([0.072 * k, 1.53 * k, -0.02 * k], [0.03 * k, 0.09 * k, 0.045 * k]),
        ellipsoid([-0.072 * k, 1.53 * k, -0.02 * k], [0.03 * k, 0.09 * k, 0.045 * k]),
      ],
      0.028 * k,
    );
    const backGrooved: SdfNode = { box: back.box, eval: (x, y, z) => back.eval(x, y, z) - 0.0018 * Math.sin(x * 160 + Math.sin(y * 10) * 1.2) };
    const hair = carve(union([cap, backGrooved], 0.012 * k), body.sdf, 0.004 * k);
    const hairC = scaled(h, hairColor([190, 142, 82], [232, 196, 128], [248, 226, 172], 1.72, 1.18));
    // Slides: thick sole + wide strap.
    const sole = union([1, -1].map((sx) => roundBox([sx * 0.105 * k, -0.006 * k, 0.038 * k], [0.04 * k, 0.012 * k, 0.122 * k], 0.01 * k)));
    const strapMask = (x: number, y: number, z: number) => Math.max(Math.abs(z - 0.055) - 0.032, 0.012 - y, y - 0.09);
    const strap = garment(body.trunk, h, () => 0.006, strapMask);
    const shoes: SdfNode = { box: { min: [-0.16 * k, -0.03 * k, -0.1 * k], max: [0.16 * k, 0.12 * k, 0.18 * k] }, eval: (x, y, z) => Math.min(sole.eval(x, y, z), strap.eval(x, y, z)) };
    return [
      { name: 'body', sdf: body.sdf, box: box(h, [-0.32, -0.02, -0.21], [0.32, 1.74, 0.19]), tris: 0, color: skinColor(body, [228, 176, 142], [214, 92, 106], [236, 128, 122], false) },
      { name: 'swimBottom', sdf: bottom, box: box(h, [-0.2, 0.76, -0.19], [0.2, 1.04, 0.15]), tris: 9000, resolution: 0.0032, color: swimColor(bottomMask), covers: within(bottom), extras: { material: 'swim' } },
      { name: 'swimTop', sdf: top, box: box(h, [-0.17, 1.17, -0.14], [0.17, 1.48, 0.15]), tris: 8000, resolution: 0.0032, color: swimColor(topMask), covers: within(topBase), extras: { material: 'swim' } },
      { name: 'hair', sdf: hair, box: box(h, [-0.14, 1.14, -0.19], [0.14, 1.76, 0.13]), tris: 30000, resolution: 0.0026, color: hairC, covers: within(cap, 0.003), weights: hairWeights(h, joints, ['hair1', 'hair2', 'hair3'], 1.6), extras: { material: 'hair' } },
      {
        name: 'shoes',
        sdf: shoes,
        box: box(h, [-0.17, -0.03, -0.1], [0.17, 0.12, 0.18]),
        tris: 5000,
        color: scaled(h, (_x, y): RGB => (y < 0.004 ? [246, 240, 228] : teal)),
        covers: within(strap),
        extras: { material: 'shoe' },
      },
    ];
  },
};

// ==========================================================================================
// VALENTINA - urban nightlife, sarcastic. Long dark wavy hair, denim jeans, satin top, boots.

const valBody: BodyParams = {
  height: 1.72, shoulder: 1.0, chest: 0.98, bust: 1.0, waist: 0.93, hip: 1.06, glute: 1.06, thigh: 0.98, calf: 0.97, arm: 0.94,
  head: 0.98, jaw: 0.94, chin: 1.12, cheek: 1.0, nose: 0.95, noseLen: 1.08, lip: 1.22, lipW: 1.0, eye: 0.98, eyeSpacing: 1.02, browArch: 1.6, tone: 0.1,
};

const valentina: CharacterDef = {
  id: 'valentina',
  body: valBody,
  hairStyle: 'long',
  groundOffset: 0.034,
  face: { skin: [220, 172, 138], liner: [22, 14, 16], brow: [46, 30, 24], eyeTilt: 0.35 },
  parts(body, joints) {
    const h = valBody.height;
    const k = h / 1.7;
    // Jeans: high-rise, slim through the thigh, subtle bootcut flare, back pockets, waistband.
    const jeansMask = (_x: number, y: number) => Math.max(y - 1.048, 0.118 - y);
    const pocket = (x: number, y: number, z: number) => {
      if (z > -0.03) return 0;
      const ax = Math.abs(x) - 0.074;
      const inX = 0.042 - Math.abs(ax);
      const bottom = 0.858 + 0.018 * (Math.abs(ax) / 0.042);
      const inY = Math.min(0.958 - y, y - bottom);
      return Math.min(inX, inY) > 0 ? 0.0022 : 0;
    };
    const jeansT = (x: number, y: number, z: number) => {
      let t = 0.0065;
      t += 0.0055 * smooth(0.9, 0.7, y);
      t += 0.02 * smooth(0.45, 0.13, y);
      if (y > 1.012) t += 0.0018;
      t += pocket(x, y, z);
      return t;
    };
    const jeans = garment(body.trunk, h, jeansT, jeansMask);
    const indigo: RGB = [52, 86, 146];
    const jeansColor = scaled(h, (x, y, z): RGB => {
      let c = indigo;
      // Fading on the front thighs and seat (whiskering / wear), darker hems.
      const wear = smooth(0.7, 0.92, y) * smooth(0.0, 0.05, Math.abs(z)) * 0.25;
      c = mix(c, [118, 152, 204], wear);
      if (pocket(x, y, z) > 0) c = mix(c, [44, 74, 130], 0.5);
      if (y > 1.012) c = mix(c, [44, 74, 132], 0.6);
      return c;
    });
    // Satin top: fitted cami with V-neck and thin straps; hem over the waistband.
    const topMask = (x: number, y: number, z: number) => {
      const front = smooth(-0.01, 0.04, z);
      const v = 1.338 - 0.05 * smooth(0.06, 0.0, Math.abs(x)) * front - 0.03 * (1 - front);
      return Math.max(y - v, 1.028 - y);
    };
    const topT = (_x: number, y: number) => 0.0068 + 0.005 * smooth(1.2, 1.1, y) * smooth(1.03, 1.07, y);
    const topBase = garment(body.trunk, h, topT, topMask);
    const strapsOnBody = strapBand(
      body.trunk,
      h,
      [1, -1].map((sx) => [
        [sx * 0.072, 1.33, 0.07],
        [sx * 0.08, 1.425, 0.0],
        [sx * 0.075, 1.33, -0.075],
      ] as V3[]),
      0.0038,
      0.0045,
    );
    const top: SdfNode = { box: topBase.box, eval: (x, y, z) => Math.min(topBase.eval(x, y, z), strapsOnBody.eval(x, y, z)) };
    // Hair: long, voluminous waves, middle part.
    const cap = hairCap(body, h, valBody, 0.015 * k, { hairlineY: 1.672, faceW: 0.062, earsVisible: false, partX: 0, volume: 0.01 });
    const wavy = (n: SdfNode): SdfNode => ({
      box: { min: [n.box.min[0] - 0.02, n.box.min[1], n.box.min[2] - 0.02], max: [n.box.max[0] + 0.02, n.box.max[1], n.box.max[2] + 0.02] },
      eval: (x, y, z) => {
        const w = smooth(1.58 * k, 1.4 * k, y);
        return n.eval(x + 0.011 * w * Math.sin(y * 32), y, z + 0.009 * w * Math.sin(y * 32 + 1.4)) - 0.0019 * Math.sin(x * 160 + Math.sin(y * 32) * 3);
      },
    });
    const back = wavy(
      union(
        [
          ellipsoid([0, 1.57 * k, -0.07 * k], [0.104 * k, 0.085 * k, 0.074 * k]),
          ellipsoid([0, 1.47 * k, -0.115 * k], [0.122 * k, 0.085 * k, 0.05 * k]),
          ellipsoid([0, 1.36 * k, -0.132 * k], [0.13 * k, 0.09 * k, 0.04 * k]),
          ellipsoid([0, 1.25 * k, -0.136 * k], [0.12 * k, 0.08 * k, 0.034 * k]),
          ellipsoid([0, 1.16 * k, -0.13 * k], [0.095 * k, 0.05 * k, 0.028 * k]),
          ellipsoid([0.07 * k, 1.57 * k, 0.012 * k], [0.03 * k, 0.07 * k, 0.04 * k]),
          ellipsoid([-0.07 * k, 1.57 * k, 0.012 * k], [0.03 * k, 0.07 * k, 0.04 * k]),
          roundCone([0.074 * k, 1.56 * k, 0.035 * k], [0.1 * k, 1.42 * k, -0.035 * k], 0.022 * k, 0.018 * k),
          roundCone([-0.074 * k, 1.56 * k, 0.035 * k], [-0.1 * k, 1.42 * k, -0.035 * k], 0.022 * k, 0.018 * k),
        ],
        0.03 * k,
      ),
    );
    const hair = carve(union([cap, back], 0.014 * k), body.sdf, 0.004 * k);
    // Boots: platform ankle boots.
    const bootMask = (_x: number, y: number) => y - 0.205;
    const bootUpper = garment(body.trunk, h, (_x, y) => 0.0065 + 0.004 * smooth(0.12, 0.2, y), bootMask);
    const soles = union(
      [1, -1].flatMap((sx) => [
        roundBox([sx * 0.105 * k, -0.012 * k, 0.04 * k], [0.039 * k, 0.019 * k, 0.12 * k], 0.008 * k),
        roundBox([sx * 0.104 * k, -0.012 * k, -0.055 * k], [0.03 * k, 0.019 * k, 0.03 * k], 0.006 * k),
      ]),
    );
    const boots: SdfNode = { box: { min: [-0.16 * k, -0.04 * k, -0.1 * k], max: [0.16 * k, 0.24 * k, 0.18 * k] }, eval: (x, y, z) => smin(bootUpper.eval(x, y, z), soles.eval(x, y, z), 0.006 * k) };
    return [
      { name: 'body', sdf: body.sdf, box: box(h, [-0.32, -0.02, -0.21], [0.32, 1.74, 0.19]), tris: 0, color: skinColor(body, [220, 172, 138], [168, 28, 52], [214, 122, 112], false) },
      { name: 'jeans', sdf: jeans, box: box(h, [-0.21, 0.08, -0.2], [0.21, 1.08, 0.16]), tris: 22000, resolution: 0.0036, color: jeansColor, covers: within(jeans), extras: { material: 'denim' } },
      { name: 'top', sdf: top, box: box(h, [-0.19, 1.0, -0.15], [0.19, 1.4, 0.16]), tris: 10000, resolution: 0.0034, color: () => [196, 22, 66], covers: within(topBase), extras: { material: 'satin' } },
      { name: 'hair', sdf: hair, box: box(h, [-0.16, 1.1, -0.2], [0.16, 1.78, 0.14]), tris: 34000, resolution: 0.0028, color: scaled(h, hairColor([28, 18, 15], [54, 34, 26], [92, 60, 40], 1.74, 1.12, 0.1)), covers: within(cap, 0.003), weights: hairWeights(h, joints, ['hair1', 'hair2', 'hair3'], 1.6), extras: { material: 'hair' } },
      { name: 'shoes', sdf: boots, box: box(h, [-0.17, -0.04, -0.1], [0.17, 0.24, 0.18]), tris: 6000, color: scaled(h, (_x, y): RGB => (y < 0.006 ? [16, 14, 16] : [30, 26, 30])), covers: within(bootUpper), extras: { material: 'leather' } },
    ];
  },
};

// ==========================================================================================
// KIRA - fitness, competitive. Copper high ponytail, colour-blocked leggings, sports top, sneakers.

const kiraBody: BodyParams = {
  height: 1.7, shoulder: 1.05, chest: 1.02, bust: 0.94, waist: 0.96, hip: 0.99, glute: 1.05, thigh: 1.04, calf: 1.1, arm: 1.06,
  head: 0.99, jaw: 1.0, chin: 1.0, cheek: 1.0, nose: 1.0, noseLen: 0.98, lip: 0.95, lipW: 0.98, eye: 1.0, eyeSpacing: 0.98, browArch: 0.5, tone: 1,
};

const kira: CharacterDef = {
  id: 'kira',
  body: kiraBody,
  hairStyle: 'ponytail',
  groundOffset: 0.028,
  face: { skin: [238, 198, 172], liner: [70, 40, 30], brow: [150, 70, 40], eyeTilt: -0.1 },
  parts(body, joints) {
    const h = kiraBody.height;
    const k = h / 1.7;
    const lime: RGB = [184, 255, 58];
    const charcoal: RGB = [36, 38, 44];
    const orange: RGB = [255, 106, 31];
    const legMask = (_x: number, y: number) => Math.max(y - 1.062, 0.135 - y);
    const leggings = garment(body.trunk, h, (_x, y) => 0.003 + (y > 1.0 ? 0.0018 : 0), legMask);
    const legColor = scaled(h, (x, y, z): RGB => {
      if (y > 1.0) return charcoal;
      // Side panels: lime stripe running down the outside of each leg.
      const outside = Math.abs(x) - (0.1 + 0.03 * smooth(0.9, 0.5, y));
      if (Math.abs(z) < 0.018 && outside > -0.01 && y > 0.16) return lime;
      // Contour seam under the glutes.
      if (z < -0.04 && Math.abs(y - (0.81 - 0.03 * smooth(0.0, 0.1, Math.abs(x)))) < 0.004) return [70, 74, 82];
      return charcoal;
    });
    const topMask = (x: number, y: number, z: number) => {
      const front = smooth(-0.01, 0.04, z);
      const neck = 1.335 - 0.035 * smooth(0.075, 0.0, Math.abs(x)) * front;
      // Racerback: higher in the back centre, cut away over the shoulder blades.
      const back = 1 - front;
      const racer = back * smooth(0.035, 0.075, Math.abs(x)) * smooth(1.27, 1.33, y) * 0.2;
      return Math.max(y - (neck + back * 0.07) + racer * 1.0, 1.178 - y);
    };
    const topShell = garment(body.trunk, h, () => 0.0042, topMask);
    const racer = strapBand(
      body.trunk,
      h,
      [1, -1].map((sx) => [
        [sx * 0.06, 1.32, 0.072],
        [sx * 0.07, 1.42, 0.01],
        [sx * 0.035, 1.39, -0.075],
        [0, 1.3, -0.088],
      ] as V3[]),
      0.012,
      0.0042,
    );
    const topBase: SdfNode = { box: topShell.box, eval: (x, y, z) => smin(topShell.eval(x, y, z), racer.eval(x, y, z), 0.003 * k) };
    const topColor = scaled(h, (_x, y): RGB => (y < 1.2 ? charcoal : lime));
    // Hair: sleek cap, ears visible, high ponytail with a tie.
    const cap = hairCap(body, h, kiraBody, 0.0065 * k, { hairlineY: 1.676, faceW: 0.068, earsVisible: true, partX: 0, volume: 0.002 });
    const pony = union(
      [
        roundCone([0, 1.695 * k, -0.058 * k], [0, 1.685 * k, -0.09 * k], 0.02 * k, 0.019 * k),
        roundCone([0, 1.685 * k, -0.09 * k], [0, 1.655 * k, -0.152 * k], 0.022 * k, 0.036 * k),
        roundCone([0, 1.655 * k, -0.152 * k], [0.004 * k, 1.555 * k, -0.182 * k], 0.036 * k, 0.034 * k),
        roundCone([0.004 * k, 1.555 * k, -0.182 * k], [-0.004 * k, 1.445 * k, -0.168 * k], 0.034 * k, 0.02 * k),
        roundCone([-0.004 * k, 1.445 * k, -0.168 * k], [0.006 * k, 1.385 * k, -0.15 * k], 0.02 * k, 0.005 * k),
      ],
      0.02 * k,
    );
    const ponyGrooved: SdfNode = { box: pony.box, eval: (x, y, z) => pony.eval(x, y, z) - 0.0018 * Math.sin(x * 260 + z * 120) };
    const tie = roundCone([0, 1.697 * k, -0.06 * k], [0, 1.688 * k, -0.088 * k], 0.023 * k, 0.022 * k);
    const hair = carve(union([cap, ponyGrooved], 0.012 * k), body.sdf, 0.003 * k);
    const hairC = scaled(h, hairColor([150, 54, 24], [196, 84, 38], [232, 132, 66], 1.72, 1.39));
    // Sneakers.
    const upper = garment(body.trunk, h, () => 0.011, (_x, y) => y - 0.118);
    const soles = union([1, -1].map((sx) => roundBox([sx * 0.105 * k, -0.004 * k, 0.034 * k], [0.041 * k, 0.016 * k, 0.108 * k], 0.014 * k)));
    const shoes: SdfNode = { box: { min: [-0.17 * k, -0.03 * k, -0.11 * k], max: [0.17 * k, 0.15 * k, 0.18 * k] }, eval: (x, y, z) => smin(upper.eval(x, y, z), soles.eval(x, y, z), 0.008 * k) };
    return [
      { name: 'body', sdf: body.sdf, box: box(h, [-0.33, -0.02, -0.21], [0.33, 1.74, 0.19]), tris: 0, color: skinColor(body, [238, 198, 172], [204, 112, 112], [240, 150, 140], true) },
      { name: 'leggings', sdf: leggings, box: box(h, [-0.2, 0.1, -0.19], [0.2, 1.09, 0.16]), tris: 20000, resolution: 0.0036, color: legColor, covers: within(leggings, 0.0012), extras: { material: 'athletic' } },
      { name: 'top', sdf: topBase, box: box(h, [-0.19, 1.14, -0.14], [0.19, 1.47, 0.15]), tris: 9000, resolution: 0.0034, color: topColor, covers: within(topBase), extras: { material: 'athletic' } },
      { name: 'hair', sdf: hair, box: box(h, [-0.13, 1.36, -0.23], [0.13, 1.76, 0.12]), tris: 20000, resolution: 0.0032, color: hairC, covers: within(cap, 0.003), weights: (x, y, z) => (z < -0.075 * k && y < 1.7 * k ? hairWeights(h, joints, ['pony1', 'pony2', 'pony3'], 1.75)(x, y, z) : [['head', 1]]), extras: { material: 'hair' } },
      { name: 'hairTie', sdf: tie, box: box(h, [-0.03, 1.66, -0.12], [0.03, 1.73, -0.03]), tris: 1200, resolution: 0.002, color: () => orange, weights: () => [['pony1', 1]], extras: { material: 'plastic' } },
      { name: 'shoes', sdf: shoes, box: box(h, [-0.17, -0.03, -0.11], [0.17, 0.15, 0.18]), tris: 6000, color: scaled(h, (_x, y, z): RGB => (y < 0.01 ? [250, 250, 246] : Math.abs(z - 0.02) < 0.012 && y > 0.05 ? orange : y < 0.035 ? lime : [242, 244, 240])), covers: within(upper), extras: { material: 'shoe' } },
    ];
  },
};

export const characterDefs: CharacterDef[] = [luna, valentina, kira];
void ellipsoid;
