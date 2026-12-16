import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { CharacterId } from '@sma/shared';
import { CHARACTERS } from '@sma/shared';
import { createMaterials, type MaterialSet } from './materials';

export const IRIS: Record<CharacterId, { iris: string; ring: string; satin?: string }> = {
  luna: { iris: '#3f9bd6', ring: '#1d4f78' },
  valentina: { iris: '#6b3e1f', ring: '#2a160a', satin: '#c4163f' },
  kira: { iris: '#4d8c4a', ring: '#1f3d1d' },
};

export interface LoadedCharacter {
  id: CharacterId;
  root: THREE.Group;
  bones: Map<string, THREE.Bone>;
  meshes: THREE.SkinnedMesh[];
  materials: MaterialSet;
  height: number;
  groundOffset: number;
  dispose(): void;
}

const loader = new GLTFLoader();
const cache = new Map<string, Promise<ArrayBuffer>>();

export function prefetchCharacter(id: CharacterId, quality: 'high' | 'low'): Promise<ArrayBuffer> {
  const url = quality === 'high' ? CHARACTERS[id].model.high : CHARACTERS[id].model.low;
  let p = cache.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`failed to load ${url}`);
      return r.arrayBuffer();
    });
    cache.set(url, p);
  }
  return p;
}

export async function loadCharacter(id: CharacterId, quality: 'high' | 'medium' | 'low'): Promise<LoadedCharacter> {
  const buf = await prefetchCharacter(id, quality === 'low' ? 'low' : 'high');
  const gltf = await loader.parseAsync(buf.slice(0), '');
  const extras = (gltf.scene.userData ?? {}) as { height?: number; groundOffset?: number };
  const height = extras.height ?? 1.7;
  const groundOffset = extras.groundOffset ?? 0.02;
  const iris = IRIS[id];
  const materials = createMaterials({ iris: iris.iris, irisRing: iris.ring, satin: iris.satin, scale: height / 1.7, quality });
  const root = new THREE.Group();
  root.name = `character-${id}`;
  const inner = gltf.scene;
  inner.position.y = groundOffset;
  root.add(inner);
  const bones = new Map<string, THREE.Bone>();
  const meshes: THREE.SkinnedMesh[] = [];
  inner.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
    const sm = o as THREE.SkinnedMesh;
    if (sm.isSkinnedMesh) {
      const matName = (sm.geometry.userData?.material as string | undefined) ?? ((sm.userData?.material as string | undefined) ?? undefined);
      sm.material = materials.byName(sm.name, matName);
      sm.castShadow = true;
      sm.receiveShadow = true;
      sm.frustumCulled = false;
      meshes.push(sm);
    }
  });
  // Bones may be plain Object3D nodes in GLTFLoader output when referenced by the skin.
  for (const sm of meshes) for (const b of sm.skeleton.bones) bones.set(b.name, b);
  return {
    id,
    root,
    bones,
    meshes,
    materials,
    height,
    groundOffset,
    dispose() {
      for (const m of meshes) m.geometry.dispose();
      materials.dispose();
    },
  };
}
