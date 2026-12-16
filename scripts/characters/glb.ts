/**
 * Tiny glTF 2.0 binary (GLB) writer for skinned, vertex-coloured meshes.
 * Bones are written as a node hierarchy in rest pose (translation only).
 */
export interface Joint {
  name: string;
  parent: string | null;
  /** World-space rest position. */
  pos: [number, number, number];
}

export interface SkinnedMeshData {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  colors?: Uint8Array; // RGBA per vertex
  uvs?: Float32Array;
  joints: Uint8Array; // 4 per vertex
  weights: Float32Array; // 4 per vertex
  indices: Uint32Array;
  extras?: Record<string, unknown>;
}

export function writeGlb(joints: Joint[], meshes: SkinnedMeshData[], extras: Record<string, unknown> = {}): Uint8Array {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];

  const addView = (data: ArrayBufferView, target?: number) => {
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      byteLength += pad;
    }
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    chunks.push(bytes.slice());
    const view: Record<string, unknown> = { buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength };
    if (target) view.target = target;
    bufferViews.push(view);
    byteLength += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const addAccessor = (
    data: Float32Array | Uint8Array | Uint16Array | Uint32Array,
    type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4',
    componentType: number,
    opts: { target?: number; normalized?: boolean; minmax?: boolean } = {},
  ) => {
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const view = addView(data, opts.target);
    const acc: Record<string, unknown> = { bufferView: view, componentType, count: data.length / comps, type };
    if (opts.normalized) acc.normalized = true;
    if (opts.minmax) {
      const min = new Array(comps).fill(Infinity);
      const max = new Array(comps).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        const c = i % comps;
        min[c] = Math.min(min[c], data[i]!);
        max[c] = Math.max(max[c], data[i]!);
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };

  const FLOAT = 5126, UBYTE = 5121, UINT = 5125, USHORT = 5123;
  const ARRAY = 34962, ELEMENT = 34963;

  // Nodes: joints first.
  const jointIndex = new Map(joints.map((j, i) => [j.name, i]));
  const nodes: Record<string, unknown>[] = joints.map((j) => {
    const parent = j.parent ? joints[jointIndex.get(j.parent)!]! : null;
    const t = parent ? [j.pos[0] - parent.pos[0], j.pos[1] - parent.pos[1], j.pos[2] - parent.pos[2]] : j.pos;
    return { name: j.name, translation: t.map((v) => Math.round(v * 1e6) / 1e6) };
  });
  for (const [i, j] of joints.entries()) {
    const children = joints.map((c, ci) => (c.parent === j.name ? ci : -1)).filter((x) => x >= 0);
    if (children.length) nodes[i]!.children = children;
  }
  const ibm = new Float32Array(joints.length * 16);
  joints.forEach((j, i) => {
    ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.pos[0], -j.pos[1], -j.pos[2], 1], i * 16);
  });
  const ibmAcc = addAccessor(ibm, 'MAT4', FLOAT);

  const gltfMeshes: Record<string, unknown>[] = [];
  const meshNodes: number[] = [];
  for (const m of meshes) {
    const attributes: Record<string, number> = {
      POSITION: addAccessor(m.positions, 'VEC3', FLOAT, { target: ARRAY, minmax: true }),
      NORMAL: addAccessor(m.normals, 'VEC3', FLOAT, { target: ARRAY }),
      JOINTS_0: addAccessor(m.joints, 'VEC4', UBYTE, { target: ARRAY }),
      WEIGHTS_0: addAccessor(m.weights, 'VEC4', FLOAT, { target: ARRAY }),
    };
    if (m.colors) attributes.COLOR_0 = addAccessor(m.colors, 'VEC4', UBYTE, { target: ARRAY, normalized: true });
    if (m.uvs) attributes.TEXCOORD_0 = addAccessor(m.uvs, 'VEC2', FLOAT, { target: ARRAY });
    const vcount = m.positions.length / 3;
    const indices = vcount < 65536 ? addAccessor(Uint16Array.from(m.indices), 'SCALAR', USHORT, { target: ELEMENT }) : addAccessor(m.indices, 'SCALAR', UINT, { target: ELEMENT });
    gltfMeshes.push({ name: m.name, primitives: [{ attributes, indices, mode: 4 }], ...(m.extras ? { extras: m.extras } : {}) });
    nodes.push({ name: m.name, mesh: gltfMeshes.length - 1, skin: 0 });
    meshNodes.push(nodes.length - 1);
  }
  const roots = joints.map((j, i) => (j.parent === null ? i : -1)).filter((x) => x >= 0);
  const gltf = {
    asset: { version: '2.0', generator: 'slap-my-ass character sculptor' },
    scene: 0,
    scenes: [{ name: 'character', nodes: [...roots, ...meshNodes], extras }],
    nodes,
    meshes: gltfMeshes,
    skins: [{ joints: joints.map((_, i) => i), inverseBindMatrices: ibmAcc, skeleton: roots[0] }],
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (json.length % 4)) % 4;
  const binPad = (4 - (byteLength % 4)) % 4;
  const total = 12 + 8 + json.length + jsonPad + 8 + byteLength + binPad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, json.length + jsonPad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  out.fill(0x20, 20 + json.length, 20 + json.length + jsonPad);
  let o = 20 + json.length + jsonPad;
  dv.setUint32(o, byteLength + binPad, true);
  dv.setUint32(o + 4, 0x004e4942, true);
  o += 8;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
