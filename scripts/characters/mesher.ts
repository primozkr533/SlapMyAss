import { gradient, type Box, type SdfNode } from './sdf.js';

export interface RawMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

/**
 * Naive Surface Nets: one vertex per surface-crossing cell, one quad per sign-changing
 * grid edge. Vertices are then projected onto the exact iso-surface with Newton steps
 * and normals come from the SDF gradient, which gives smooth, sculpt-like surfaces.
 */
export function surfaceNets(field: SdfNode, box: Box, h: number): RawMesh {
  const nx = Math.ceil((box.max[0] - box.min[0]) / h) + 2;
  const ny = Math.ceil((box.max[1] - box.min[1]) / h) + 2;
  const nz = Math.ceil((box.max[2] - box.min[2]) / h) + 2;
  const ox = box.min[0] - h, oy = box.min[1] - h, oz = box.min[2] - h;
  const vals = new Float32Array(nx * ny * nz);
  const idx = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  // Narrow band: evaluate a coarse grid first and only refine coarse cells near the surface.
  const S = 4;
  const H = h * S;
  const cx = Math.ceil(nx / S) + 1, cy = Math.ceil(ny / S) + 1, cz = Math.ceil(nz / S) + 1;
  const coarse = new Float32Array(cx * cy * cz);
  const cid = (i: number, j: number, k: number) => i + cx * (j + cy * k);
  for (let k = 0; k < cz; k++) for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) coarse[cid(i, j, k)] = field.eval(ox + i * H, oy + j * H, oz + k * H);
  const band = H * 1.9;
  for (let k = 0; k < nz; k++) {
    const z = oz + k * h;
    const ck = Math.floor(k / S);
    for (let j = 0; j < ny; j++) {
      const y = oy + j * h;
      const cj = Math.floor(j / S);
      for (let i = 0; i < nx; i++) {
        const ci = Math.floor(i / S);
        let near = false;
        let sample = 0;
        for (let c = 0; c < 8 && !near; c++) {
          const v = coarse[cid(ci + (c & 1), cj + ((c >> 1) & 1), ck + ((c >> 2) & 1))]!;
          if (c === 0) sample = v;
          if (Math.abs(v) < band || (v < 0) !== (sample < 0)) near = true;
        }
        vals[idx(i, j, k)] = near ? field.eval(ox + i * h, y, z) : sample;
      }
    }
  }
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cidx = (i: number, j: number, k: number) => i + (nx - 1) * (j + (ny - 1) * k);
  const pos: number[] = [];
  const corners = [
    [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
    [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
  ] as const;
  const edges = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ] as const;
  const cv = new Float64Array(8);
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          const [a, b, d] = corners[c]!;
          cv[c] = vals[idx(i + a, j + b, k + d)]!;
          if (cv[c]! < 0) inside++;
        }
        if (inside === 0 || inside === 8) continue;
        let sx = 0, sy = 0, sz = 0, n = 0;
        for (const [e0, e1] of edges) {
          const v0 = cv[e0]!, v1 = cv[e1]!;
          if (v0 < 0 === v1 < 0) continue;
          const t = v0 / (v0 - v1);
          const c0 = corners[e0]!, c1 = corners[e1]!;
          sx += c0[0] + (c1[0] - c0[0]) * t;
          sy += c0[1] + (c1[1] - c0[1]) * t;
          sz += c0[2] + (c1[2] - c0[2]) * t;
          n++;
        }
        cellVert[cidx(i, j, k)] = pos.length / 3;
        pos.push(ox + (i + sx / n) * h, oy + (j + sy / n) * h, oz + (k + sz / n) * h);
      }
  const tris: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) tris.push(a, c, b, a, d, c);
    else tris.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const v = vals[idx(i, j, k)]! < 0;
        // x-edge (i,j,k)-(i+1,j,k): cells sharing it vary in j-1..j, k-1..k
        if (i < nx - 1 && v !== vals[idx(i + 1, j, k)]! < 0)
          quad(cellVert[cidx(i, j - 1, k - 1)]!, cellVert[cidx(i, j, k - 1)]!, cellVert[cidx(i, j, k)]!, cellVert[cidx(i, j - 1, k)]!, !v);
        if (j < ny - 1 && v !== vals[idx(i, j + 1, k)]! < 0)
          quad(cellVert[cidx(i - 1, j, k - 1)]!, cellVert[cidx(i - 1, j, k)]!, cellVert[cidx(i, j, k)]!, cellVert[cidx(i, j, k - 1)]!, !v);
        if (k < nz - 1 && v !== vals[idx(i, j, k + 1)]! < 0)
          quad(cellVert[cidx(i - 1, j - 1, k)]!, cellVert[cidx(i, j - 1, k)]!, cellVert[cidx(i, j, k)]!, cellVert[cidx(i - 1, j, k)]!, !v);
      }
  // Project onto the surface and compute normals.
  const positions = new Float32Array(pos.length);
  const normals = new Float32Array(pos.length);
  for (let v = 0; v < pos.length / 3; v++) {
    let x = pos[v * 3]!, y = pos[v * 3 + 1]!, z = pos[v * 3 + 2]!;
    for (let it = 0; it < 3; it++) {
      const d = field.eval(x, y, z);
      if (Math.abs(d) < 1e-5) break;
      const g = gradient(field, x, y, z);
      const step = Math.max(-h, Math.min(h, d));
      x -= g[0] * step;
      y -= g[1] * step;
      z -= g[2] * step;
    }
    const g = gradient(field, x, y, z);
    positions.set([x, y, z], v * 3);
    normals.set(g, v * 3);
  }
  return { positions, normals, indices: Uint32Array.from(tris) };
}
