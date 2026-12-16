import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { CharacterId } from '@sma/shared';
import { loadCharacter } from '../stage/character';
import { CharacterRig, type RigMode, type RigMood } from '../stage/rig';

/** Developer page: inspect a character model from fixed angles (used for visual QA screenshots). */
export function StageLab() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const id = (params.get('char') ?? 'luna') as CharacterId;
    const view = params.get('view') ?? 'front';
    const alpha = params.get('alpha') === '1';
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    ref.current!.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = alpha ? null : new THREE.Color('#2a2230');
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.5;
    const key = new THREE.DirectionalLight('#fff1e0', 2.6);
    key.position.set(1.5, 3, 2.5);
    key.castShadow = true;
    scene.add(key);
    const rim = new THREE.DirectionalLight('#ff4f8a', 3);
    rim.position.set(-2, 2, -2);
    scene.add(rim);
    scene.add(new THREE.HemisphereLight('#9ab8ff', '#3a2020', 0.6));
    const cam = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.05, 50);
    const views: Record<string, [THREE.Vector3, THREE.Vector3]> = {
      front: [new THREE.Vector3(0, 0.95, 4.2), new THREE.Vector3(0, 0.88, 0)],
      back: [new THREE.Vector3(0, 0.95, -4.2), new THREE.Vector3(0, 0.88, 0)],
      side: [new THREE.Vector3(4.2, 0.95, 0), new THREE.Vector3(0, 0.88, 0)],
      face: [new THREE.Vector3(0, 1.6, 0.75), new THREE.Vector3(0, 1.57, 0)],
      rear: [new THREE.Vector3(0, 1.0, -1.55), new THREE.Vector3(0, 0.93, 0)],
      three: [new THREE.Vector3(2.4, 1.3, 3.2), new THREE.Vector3(0, 0.9, 0)],
    };
    const [pos, target] = views[view] ?? views.front!;
    cam.position.copy(pos);
    cam.lookAt(target);
    let disposed = false;
    loadCharacter(id, (params.get('q') as 'high' | 'low') ?? 'high').then((c) => {
      if (disposed) return;
      scene.add(c.root);
      const ground = new THREE.Mesh(new THREE.CircleGeometry(1.2, 48), new THREE.MeshStandardMaterial({ color: '#191219', roughness: 0.9 }));
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      if (!alpha) scene.add(ground);
      const mode = params.get('mode') as RigMode | null;
      if (mode) {
        const rig = new CharacterRig(id, c.root, c.bones);
        rig.setMode(mode);
        const mood = params.get('mood') as RigMood | null;
        if (mood) rig.setMood(mood, 99);
        const steps = Number(params.get('steps') ?? 60);
        const react = params.get('react');
        const reactAt = Number(params.get('reactAt') ?? 30);
        for (let i = 0; i < steps; i++) {
          if (react && i === reactAt) rig.react(Number(react));
          rig.update(1 / 60);
        }
      }
      renderer.render(scene, cam);
      document.body.dataset.ready = '1';
    });
    return () => {
      disposed = true;
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return <div ref={ref} />;
}
