/**
 * Character sculptor: builds the three original characters as rigged, skinned GLB models.
 *
 *   pnpm tsx scripts/characters/build.ts            # all characters
 *   pnpm tsx scripts/characters/build.ts luna       # one character
 *
 * Output: apps/web/public/assets/characters/<id>/<id>.glb and <id>-low.glb
 * The models are original work generated entirely by this script (no third-party assets).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptSimplifier } from 'meshoptimizer';
import { buildBody, skeleton, type Body, type BodyParams, type Prim } from './anatomy.js';
import { writeGlb, type Joint, type SkinnedMeshData } from './glb.js';
import { surfaceNets, type RawMesh } from './mesher.js';
import { characterDefs, type CharacterDef, type PartDef } from './defs.js';
import { gradient, type SdfNode, type V3 } from './sdf.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '../../apps/web/public/assets/characters');

// ------------------------------------------------------------------------------------------
// Geometry helpers

function simplify(m: RawMesh, targetTris: number, errorTarget = 0.002): RawMesh {
  if (m.indices.length / 3 <= targetTris) return m;
  const [idx] = MeshoptSimplifier.simplify(m.indices, m.positions, 3, targetTris * 3, errorTarget, ['LockBorder']);
  // Compact vertices.
  const remap = new Int32Array(m.positions.length / 3).fill(-1);
  const pos: number[] = [];
  const out = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) {
    const v = idx[i]!;
    if (remap[v] === -1) {
      remap[v] = pos.length / 3;
      pos.push(m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!);
    }
    out[i] = remap[v]!;
  }
  const positions = Float32Array.from(pos);
  return { positions, normals: new Float32Array(positions.length), indices: out };
}

function recomputeNormals(m: RawMesh, field: SdfNode | null): void {
  if (field) {
    for (let v = 0; v < m.positions.length / 3; v++) {
      const g = gradient(field, m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!);
      m.normals.set(g, v * 3);
    }
    return;
  }
  m.normals.fill(0);
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t]!, b = m.indices[t + 1]!, c = m.indices[t + 2]!;
    const ax = m.positions[a * 3]!, ay = m.positions[a * 3 + 1]!, az = m.positions[a * 3 + 2]!;
    const e1 = [m.positions[b * 3]! - ax, m.positions[b * 3 + 1]! - ay, m.positions[b * 3 + 2]! - az];
    const e2 = [m.positions[c * 3]! - ax, m.positions[c * 3 + 1]! - ay, m.positions[c * 3 + 2]! - az];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    for (const v of [a, b, c]) for (let i = 0; i < 3; i++) m.normals[v * 3 + i]! += n[i]!;
  }
  for (let v = 0; v < m.normals.length / 3; v++) {
    const l = Math.hypot(m.normals[v * 3]!, m.normals[v * 3 + 1]!, m.normals[v * 3 + 2]!) || 1;
    for (let i = 0; i < 3; i++) m.normals[v * 3 + i]! /= l;
  }
}

/** Ensures triangle winding matches the outward normals (Surface Nets orientation can vary). */
function fixWinding(m: RawMesh): void {
  let agree = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t]!, b = m.indices[t + 1]!, c = m.indices[t + 2]!;
    const p = (i: number) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const e1 = [pb[0]! - pa[0]!, pb[1]! - pa[1]!, pb[2]! - pa[2]!];
    const e2 = [pc[0]! - pa[0]!, pc[1]! - pa[1]!, pc[2]! - pa[2]!];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    agree += Math.sign(n[0]! * m.normals[a * 3]! + n[1]! * m.normals[a * 3 + 1]! + n[2]! * m.normals[a * 3 + 2]!);
  }
  if (agree < 0) {
    for (let t = 0; t < m.indices.length; t += 3) {
      const tmp = m.indices[t + 1]!;
      m.indices[t + 1] = m.indices[t + 2]!;
      m.indices[t + 2] = tmp;
    }
  }
}

function removeTriangles(m: RawMesh, drop: (x: number, y: number, z: number) => boolean): RawMesh {
  const n = m.positions.length / 3;
  const dropped = new Uint8Array(n);
  for (let v = 0; v < n; v++) dropped[v] = drop(m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!) ? 1 : 0;
  const keep: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t]!, b = m.indices[t + 1]!, c = m.indices[t + 2]!;
    if (dropped[a] && dropped[b] && dropped[c]) continue;
    keep.push(a, b, c);
  }
  return { ...m, indices: Uint32Array.from(keep) };
}

// ------------------------------------------------------------------------------------------
// Skinning

function skinWeights(
  m: RawMesh,
  prims: Prim[],
  joints: Joint[],
  override?: (x: number, y: number, z: number) => [string, number][] | null,
  exclude?: (x: number, y: number, z: number, bone: string) => boolean,
): { joints: Uint8Array; weights: Float32Array } {
  const jIndex = new Map(joints.map((j, i) => [j.name, i]));
  const n = m.positions.length / 3;
  const J = new Uint8Array(n * 4);
  const W = new Float32Array(n * 4);
  const sigma = 0.011;
  for (let v = 0; v < n; v++) {
    const x = m.positions[v * 3]!, y = m.positions[v * 3 + 1]!, z = m.positions[v * 3 + 2]!;
    let list: [string, number][] | null = override ? override(x, y, z) : null;
    if (!list) {
      const acc = new Map<string, number>();
      for (const p of prims) {
        const b = p.node.box;
        const bd = Math.hypot(Math.max(b.min[0] - x, 0, x - b.max[0]), Math.max(b.min[1] - y, 0, y - b.max[1]), Math.max(b.min[2] - z, 0, z - b.max[2]));
        if (bd > 0.07) continue;
        const d = p.node.eval(x, y, z);
        const w = Math.exp(-Math.max(d, 0) / sigma);
        if (w < 1e-4) continue;
        if (exclude && exclude(x, y, z, p.bone)) continue;
        acc.set(p.bone, (acc.get(p.bone) ?? 0) + w * w);
      }
      list = [...acc.entries()];
    }
    list.sort((a, b) => b[1] - a[1]);
    const top = list.slice(0, 4);
    const sum = top.reduce((a, b) => a + b[1], 0) || 1;
    for (let i = 0; i < 4; i++) {
      const e = top[i];
      J[v * 4 + i] = e ? (jIndex.get(e[0]) ?? 0) : 0;
      W[v * 4 + i] = e ? e[1] / sum : 0;
    }
    if (!top.length) {
      J[v * 4] = jIndex.get('hips') ?? 0;
      W[v * 4] = 1;
    }
  }
  return { joints: J, weights: W };
}

/** Linear chain weights along a list of bones (hair / ponytail). */
export function chainWeights(joints: Joint[], chain: string[], x: number, y: number, z: number): [string, number][] {
  const pts = chain.map((c) => joints.find((j) => j.name === c)!.pos);
  const out: [string, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(x - pts[i]![0], y - pts[i]![1], z - pts[i]![2]);
    out.push([chain[i]!, 1 / (d * d + 0.0004)]);
  }
  return out;
}

// ------------------------------------------------------------------------------------------
// Parametric facial parts

interface PartMesh {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
}
const emptyPart = (): PartMesh => ({ positions: [], normals: [], uvs: [], colors: [], indices: [] });

/** UV sphere with its pole along +Z (front); u = azimuth, v = angle from the front pole (0..1). */
function sphereFront(part: PartMesh, c: V3, r: number, segs = 24, rings = 18, maxTheta = Math.PI, color: [number, number, number, number] = [255, 255, 255, 255]) {
  const base = part.positions.length / 3;
  for (let i = 0; i <= rings; i++) {
    const th = (i / rings) * maxTheta;
    for (let j = 0; j <= segs; j++) {
      const ph = (j / segs) * Math.PI * 2;
      const nx = Math.sin(th) * Math.cos(ph), ny = Math.sin(th) * Math.sin(ph), nz = Math.cos(th);
      part.positions.push(c[0] + r * nx, c[1] + r * ny, c[2] + r * nz);
      part.normals.push(nx, ny, nz);
      part.uvs.push(j / segs, th / Math.PI);
      part.colors.push(...color);
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      const a = base + i * (segs + 1) + j, b = a + segs + 1;
      part.indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
}

/** Upper eyelid: a spherical cap above the eye, open edge tilted; skinned to the lid bone. */
function eyelid(part: PartMesh, c: V3, r: number, skin: [number, number, number], liner: [number, number, number], tilt: number) {
  const base = part.positions.length / 3;
  const segs = 22, rings = 10;
  // Cap spanning polar angle 0..open around the +Y-ish axis rotated toward the front.
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const th = 0.42 + t * 0.9; // from inside the socket down past the front
    for (let j = 0; j <= segs; j++) {
      const ph = -Math.PI * 0.62 + (j / segs) * Math.PI * 1.24 + tilt * 0.0;
      // Pole = +Y, sweep toward +Z
      const nx = Math.sin(th) * Math.sin(ph);
      const ny = Math.cos(th) + tilt * nx * 0.25;
      const nz = Math.sin(th) * Math.cos(ph);
      const l = Math.hypot(nx, ny, nz);
      part.positions.push(c[0] + (r * nx) / l, c[1] + (r * ny) / l, c[2] + (r * nz) / l);
      part.normals.push(nx / l, ny / l, nz / l);
      part.uvs.push(j / segs, t);
      const edge = t > 0.8 ? 1 : 0;
      const col = edge ? liner : skin;
      part.colors.push(col[0], col[1], col[2], 255);
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      const a = base + i * (segs + 1) + j, b = a + segs + 1;
      part.indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
}

/** Eyebrow: a tapered ribbon lying on the head surface along a quadratic arc. */
function brow(part: PartMesh, inner: V3, peak: V3, outer: V3, w0: number, w1: number, color: [number, number, number], surface: SdfNode) {
  const base = part.positions.length / 3;
  const N = 16;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const q = (a: number, b: number, c: number) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * b + t * t * c;
    const p: V3 = [q(inner[0], peak[0], outer[0]), q(inner[1], peak[1], outer[1]), q(inner[2], peak[2], outer[2])];
    const w = w0 + (w1 - w0) * Math.pow(t, 1.2);
    for (const side of [-1, 1]) {
      let x = p[0], y = p[1] + side * w * (side > 0 ? 0.7 : 1), z = p[2];
      for (let it = 0; it < 4; it++) {
        const d = surface.eval(x, y, z) - 0.00045;
        const g = gradient(surface, x, y, z);
        x -= g[0] * d;
        y -= g[1] * d;
        z -= g[2] * d;
      }
      const g = gradient(surface, x, y, z);
      part.positions.push(x, y, z);
      part.normals.push(g[0], g[1], g[2]);
      part.uvs.push(t, side > 0 ? 1 : 0);
      part.colors.push(color[0], color[1], color[2], 255);
    }
  }
  for (let i = 0; i < N; i++) {
    const a = base + i * 2;
    part.indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3, a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

/** glTF vertex colours are linear; authoring is in sRGB. */
export function toLinear(c: number): number {
  const v = Math.max(0, Math.min(255, c)) / 255;
  const l = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  return Math.round(l * 255);
}

function vertexColors(m: RawMesh, fn: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => [number, number, number]): Uint8Array {
  const n = m.positions.length / 3;
  const out = new Uint8Array(n * 4);
  for (let v = 0; v < n; v++) {
    const c = fn(m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!, m.normals[v * 3]!, m.normals[v * 3 + 1]!, m.normals[v * 3 + 2]!);
    out[v * 4] = toLinear(c[0]);
    out[v * 4 + 1] = toLinear(c[1]);
    out[v * 4 + 2] = toLinear(c[2]);
    out[v * 4 + 3] = 255;
  }
  return out;
}

function meshPart(
  name: string,
  def: PartDef,
  body: Body,
  joints: Joint[],
  h: number,
  targetTris: number,
): { mesh: SkinnedMeshData; raw: RawMesh } {
  const t0 = performance.now();
  let raw = surfaceNets(def.sdf, def.box, h);
  raw = simplify(raw, targetTris, def.simplifyError ?? 0.0015);
  recomputeNormals(raw, def.sdf);
  fixWinding(raw);
  // Torso skin and all garments must not follow the arms: otherwise raising an arm drags the
  // side of the top or the hip of the trousers with it.
  const isArm = (bone: string) => /^(upperArm|foreArm|hand)/.test(bone);
  const k = joints.find((j) => j.name === 'head')!.pos[1] / 1.535;
  const exclude =
    name === 'body' || name === 'head'
      ? (x: number, y: number, z: number, bone: string) => isArm(bone) && y < 1.33 * k && body.trunk.eval(x, y, z) < 0.004
      : (_x: number, _y: number, _z: number, bone: string) => isArm(bone);
  const sk = skinWeights(raw, body.prims, joints, def.weights, exclude);
  const colors = def.color ? vertexColors(raw, def.color) : undefined;
  console.log(`  ${name.padEnd(12)} ${String(raw.indices.length / 3).padStart(6)} tris  ${Math.round(performance.now() - t0)} ms`);
  return {
    raw,
    mesh: { name, positions: raw.positions, normals: raw.normals, indices: raw.indices, ...sk, ...(colors ? { colors } : {}), extras: def.extras },
  };
}

function partToMesh(name: string, p: PartMesh, joints: Joint[], weightFn: (x: number, y: number, z: number, i: number) => [string, number][]): SkinnedMeshData {
  const n = p.positions.length / 3;
  const jIndex = new Map(joints.map((j, i) => [j.name, i]));
  const J = new Uint8Array(n * 4);
  const W = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const list = weightFn(p.positions[v * 3]!, p.positions[v * 3 + 1]!, p.positions[v * 3 + 2]!, v).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = list.reduce((a, b) => a + b[1], 0) || 1;
    list.forEach(([bone, w], i) => {
      J[v * 4 + i] = jIndex.get(bone) ?? 0;
      W[v * 4 + i] = w / sum;
    });
  }
  return {
    name,
    positions: Float32Array.from(p.positions),
    normals: Float32Array.from(p.normals),
    uvs: Float32Array.from(p.uvs),
    colors: Uint8Array.from(p.colors.map((c, i) => (i % 4 === 3 ? c : toLinear(c)))),
    indices: Uint32Array.from(p.indices),
    joints: J,
    weights: W,
  };
}

export async function buildCharacter(def: CharacterDef, quality: 'high' | 'low'): Promise<Uint8Array> {
  await MeshoptSimplifier.ready;
  const hq = quality === 'high';
  const p: BodyParams = def.body;
  const body = buildBody(p);
  const joints = skeleton(p, def.hairStyle);
  const parts = def.parts(body, joints);
  const meshes: SkinnedMeshData[] = [];
  const h = hq ? 0.0042 : 0.0065;

  // Body, with skin hidden under garments removed (prevents poke-through when animating).
  const bodyPart = parts.find((x) => x.name === 'body')!;
  const covering = parts.filter((x) => x.covers);
  const b = meshPart('body', { ...bodyPart, sdf: body.sdf }, body, joints, h, hq ? 46000 : 12000);
  const neckCut = 1.475 * (p.height / 1.7);
  const culled = removeTriangles(b.raw, (x, y, z) => y > neckCut || covering.some((c) => c.covers!(x, y, z)));
  b.mesh.indices = culled.indices;
  meshes.push(b.mesh);
  // The head gets its own, finer mesh (faces need ~1.6 mm detail); it overlaps the body at the neck.
  const k = p.height / 1.7;
  const headBox = { min: [-0.1 * k, 1.445 * k, -0.11 * k] as V3, max: [0.1 * k, 1.74 * k, 0.125 * k] as V3 };
  const headSdf: SdfNode = { box: headBox, eval: (x, y, z) => Math.max(body.sdf.eval(x, y, z), 1.448 * k - y) };
  const hm = meshPart('head', { ...bodyPart, sdf: headSdf, box: headBox }, body, joints, hq ? 0.0017 : 0.003, hq ? 22000 : 6000);
  const hculled = removeTriangles(hm.raw, (x, y, z) => y < 1.46 * k || covering.some((c) => c.covers!(x, y, z)));
  hm.mesh.indices = hculled.indices;
  meshes.push(hm.mesh);

  for (const part of parts) {
    if (part.name === 'body') continue;
    const target = Math.round((hq ? part.tris : part.tris * 0.3) || 8000);
    meshes.push(meshPart(part.name, part, body, joints, part.resolution ? (hq ? part.resolution : part.resolution * 1.6) : h, target).mesh);
  }

  // Eyes, lids, brows, mouth.
  const face = def.face;
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const eye = body.anchors[`eye${side}`]!;
    const c: V3 = [eye[0], eye[1], eye[2] - 0.0012 * (p.height / 1.7)];
    const r = 0.0124 * p.eye * (p.height / 1.7);
    const eyeMesh = emptyPart();
    sphereFront(eyeMesh, c, r);
    meshes.push(partToMesh(`eye${side}`, eyeMesh, joints, () => [[`eye${side}`, 1]]));
    const lid = emptyPart();
    eyelid(lid, c, r * 1.035, face.skin, face.liner, sx * face.eyeTilt);
    meshes.push(partToMesh(`lid${side}`, lid, joints, () => [[`lid${side}`, 1]]));
    const k = p.height / 1.7;
    const bx = eye[0];
    const browMesh = emptyPart();
    const arch = 0.004 * p.browArch;
    brow(
      browMesh,
      [bx - sx * 0.017 * k, eye[1] + 0.0175 * k, eye[2] + 0.0125 * k],
      [bx + sx * 0.006 * k, eye[1] + (0.0225 + arch) * k, eye[2] + 0.011 * k],
      [bx + sx * 0.022 * k, eye[1] + (0.0185 + arch * 0.4) * k, eye[2] + 0.0015 * k],
      0.0024 * k,
      0.0009 * k,
      face.brow,
      body.head,
    );
    meshes.push(partToMesh(`brow${side}`, browMesh, joints, () => [[`brow${side}`, 1]]));
  }
  // Mouth: thin dark lens between the lips; lower half follows the jaw, corners follow mouth bones.
  {
    const k = p.height / 1.7;
    const m = emptyPart();
    const mc = body.anchors.mouth!;
    const w = 0.0148 * p.lipW * k;
    const N = 20, R = 4;
    for (let i = 0; i <= N; i++) {
      const u = i / N; // left -> right
      const x = (u * 2 - 1) * w;
      for (let j = 0; j <= R; j++) {
        const t = j / R; // 0 top -> 1 bottom
        const hh = (1 - Math.pow(Math.abs(u * 2 - 1), 2.2)) * 0.0011 * k;
        let y = mc[1] + 0.0008 * k + (0.5 - t) * 2 * hh;
        let z = mc[2] + 0.004 * k;
        // Project onto the face just in front of the lip seam.
        for (let it = 0; it < 4; it++) {
          const d = body.head.eval(x, y, z) - 0.0006;
          const g = gradient(body.head, x, y, z);
          z -= g[2] * d;
          y -= g[1] * d * 0.2;
        }
        m.positions.push(x, y, z);
        m.normals.push(0, 0, 1);
        m.uvs.push(u, t);
        const teeth = t < 0.35 && Math.abs(u * 2 - 1) < 0.75;
        m.colors.push(...(teeth ? [236, 232, 226, 255] : [74, 16, 26, 255]));
      }
    }
    for (let i = 0; i < N; i++)
      for (let j = 0; j < R; j++) {
        const a = i * (R + 1) + j, b2 = a + R + 1;
        m.indices.push(a, b2, a + 1, b2, b2 + 1, a + 1);
      }
    meshes.push(
      partToMesh('mouth', m, joints, (x, _y, _z, i) => {
        const t = (i % (R + 1)) / R;
        const side = x > 0 ? 'mouthL' : 'mouthR';
        const corner = Math.pow(Math.min(1, Math.abs(x) / w), 3);
        return [
          [t > 0.5 ? 'jaw' : 'head', (1 - corner) * (t > 0.5 ? 1 : 1)],
          [side, corner + 1e-4],
        ];
      }),
    );
  }

  return writeGlb(joints, meshes, {
    character: def.id,
    height: p.height,
    groundOffset: def.groundOffset,
    anchors: body.anchors,
    generator: 'scripts/characters/build.ts',
    license: 'Original work for SLAP MY ASS, procedurally generated. All rights reserved by the project owner.',
  });
}

async function main() {
  const which = process.argv.slice(2);
  for (const def of characterDefs) {
    if (which.length && !which.includes(def.id)) continue;
    const dir = path.join(OUT, def.id);
    mkdirSync(dir, { recursive: true });
    for (const q of ['high', 'low'] as const) {
      console.log(`${def.id} (${q})`);
      const glb = await buildCharacter(def, q);
      const file = path.join(dir, q === 'high' ? `${def.id}.glb` : `${def.id}-low.glb`);
      writeFileSync(file, glb);
      console.log(`  -> ${path.relative(process.cwd(), file)} ${(glb.length / 1024).toFixed(0)} KB`);
    }
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
