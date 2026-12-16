/**
 * Minimal signed-distance-field modelling kit used to sculpt the characters.
 * Shapes are combined into a tree; every node carries a bounding box so evaluation
 * can skip far-away primitives (returns a conservative lower bound instead).
 */
export type V3 = [number, number, number];

export interface Box {
  min: V3;
  max: V3;
}

export interface SdfNode {
  box: Box;
  eval(x: number, y: number, z: number): number;
  /** Optional tag (bone / region) for primitives. */
  tag?: string;
}

const INF_BOX: Box = { min: [-1e9, -1e9, -1e9], max: [1e9, 1e9, 1e9] };

function boxDist(b: Box, x: number, y: number, z: number): number {
  const dx = Math.max(b.min[0] - x, 0, x - b.max[0]);
  const dy = Math.max(b.min[1] - y, 0, y - b.max[1]);
  const dz = Math.max(b.min[2] - z, 0, z - b.max[2]);
  return Math.hypot(dx, dy, dz);
}

function grow(b: Box, r: number): Box {
  return { min: [b.min[0] - r, b.min[1] - r, b.min[2] - r], max: [b.max[0] + r, b.max[1] + r, b.max[2] + r] };
}

function unionBox(bs: Box[]): Box {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const b of bs) for (let i = 0; i < 3; i++) {
    min[i] = Math.min(min[i]!, b.min[i]!);
    max[i] = Math.max(max[i]!, b.max[i]!);
  }
  return { min, max };
}

/** Ellipsoid (approximate but well-behaved distance). Optional rotation about X (pitch) then Z (roll). */
export function ellipsoid(c: V3, r: V3, tag?: string, rotX = 0, rotZ = 0): SdfNode {
  const R = Math.max(...r);
  const cx = Math.cos(rotX), sx = Math.sin(rotX), cz = Math.cos(rotZ), sz = Math.sin(rotZ);
  return {
    tag,
    box: grow({ min: [c[0], c[1], c[2]], max: [c[0], c[1], c[2]] }, R),
    eval(x, y, z) {
      let px = x - c[0], py = y - c[1], pz = z - c[2];
      // inverse rotation: Z then X
      const qx = cz * px + sz * py;
      let qy = -sz * px + cz * py;
      px = qx;
      py = qy;
      qy = cx * py + sx * pz;
      const qz = -sx * py + cx * pz;
      py = qy;
      pz = qz;
      const k0 = Math.hypot(px / r[0], py / r[1], pz / r[2]);
      const k1 = Math.hypot(px / (r[0] * r[0]), py / (r[1] * r[1]), pz / (r[2] * r[2]));
      if (k1 === 0) return -Math.min(...r);
      return (k0 * (k0 - 1)) / k1;
    },
  };
}

/** Round cone (capsule with different radii at both ends). */
export function roundCone(a: V3, b: V3, ra: number, rb: number, tag?: string): SdfNode {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = ra - rb;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const box = unionBox([grow({ min: a, max: a }, ra), grow({ min: b, max: b }, rb)]);
  return {
    tag,
    box,
    eval(x, y, z) {
      const pax = x - a[0], pay = y - a[1], paz = z - a[2];
      const yv = pax * bax + pay * bay + paz * baz;
      const zv = yv - l2;
      const qx = pax * l2 - bax * yv, qy = pay * l2 - bay * yv, qz = paz * l2 - baz * yv;
      const x2 = qx * qx + qy * qy + qz * qz;
      const y2 = yv * yv * l2;
      const z2 = zv * zv * l2;
      const k = Math.sign(rr) * rr * rr * x2;
      if (Math.sign(zv) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - rb;
      if (Math.sign(yv) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - ra;
      return (Math.sqrt(x2 * a2 * il2) + yv * rr) * il2 - ra;
    },
  };
}

export function capsule(a: V3, b: V3, r: number, tag?: string): SdfNode {
  return roundCone(a, b, r, r, tag);
}

/** Rounded box, axis aligned, with optional rotation about Y. */
export function roundBox(c: V3, half: V3, round: number, tag?: string, rotY = 0): SdfNode {
  const cy = Math.cos(rotY), sy = Math.sin(rotY);
  const R = Math.hypot(...half) + round;
  return {
    tag,
    box: grow({ min: c, max: c }, R),
    eval(x, y, z) {
      let px = x - c[0];
      const py = y - c[1];
      let pz = z - c[2];
      const rx = cy * px - sy * pz;
      pz = sy * px + cy * pz;
      px = rx;
      const qx = Math.abs(px) - half[0] + round, qy = Math.abs(py) - half[1] + round, qz = Math.abs(pz) - half[2] + round;
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - round;
    },
  };
}

/** Half-space: negative where n.p < d (n need not be normalised). */
export function halfSpace(n: V3, d: number): SdfNode {
  const m = Math.hypot(...n);
  return { box: INF_BOX, eval: (x, y, z) => (n[0] * x + n[1] * y + n[2] * z - d) / m };
}

/** Arbitrary function with an explicit box (used for masks). */
export function fn(box: Box, f: (x: number, y: number, z: number) => number, tag?: string): SdfNode {
  return { box, eval: f, tag };
}

export function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

export function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

export function union(children: SdfNode[], k = 0): SdfNode {
  const box = grow(unionBox(children.map((c) => c.box)), k);
  return {
    box,
    eval(x, y, z) {
      let d = Infinity;
      for (const c of children) {
        const bd = boxDist(c.box, x, y, z);
        if (bd > d + k) continue; // cannot affect the (smooth) minimum
        const v = bd > 0.06 ? Math.max(bd, c.eval(x, y, z)) : c.eval(x, y, z);
        d = d === Infinity ? v : smin(d, v, k);
      }
      return d === Infinity ? boxDist(box, x, y, z) + 0.1 : d;
    },
  };
}

export function intersect(a: SdfNode, b: SdfNode, k = 0): SdfNode {
  return { box: a.box, eval: (x, y, z) => smax(a.eval(x, y, z), b.eval(x, y, z), k) };
}

export function subtract(a: SdfNode, b: SdfNode, k = 0): SdfNode {
  return { box: a.box, eval: (x, y, z) => smax(a.eval(x, y, z), -b.eval(x, y, z), k) };
}

export function offset(a: SdfNode, d: number | ((x: number, y: number, z: number) => number)): SdfNode {
  const maxD = typeof d === 'number' ? d : 0.03;
  return {
    box: grow(a.box, Math.max(0, maxD)),
    eval: (x, y, z) => a.eval(x, y, z) - (typeof d === 'number' ? d : d(x, y, z)),
  };
}

/** Mirrors a builder across X (for symmetric parts). */
export function mirrorX(p: V3): V3 {
  return [-p[0], p[1], p[2]];
}

export function gradient(n: SdfNode, x: number, y: number, z: number, h = 0.0008): V3 {
  const gx = n.eval(x + h, y, z) - n.eval(x - h, y, z);
  const gy = n.eval(x, y + h, z) - n.eval(x, y - h, z);
  const gz = n.eval(x, y, z + h) - n.eval(x, y, z - h);
  const m = Math.hypot(gx, gy, gz) || 1;
  return [gx / m, gy / m, gz / m];
}
