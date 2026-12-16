import * as THREE from 'three';
import gsap from 'gsap';
import { CHARACTERS, CHARACTER_IDS, type CharacterId } from '@sma/shared';
import { loadCharacter, type LoadedCharacter } from './character';
import { CharacterRig, type RigMode } from './rig';
import { createSet, mulberry, type StageSet } from './environments';
import { lobbyOrder } from './order';

export type StageView = 'lobby' | 'gameplay' | 'victory' | 'summary';
export type QualityTier = 'high' | 'medium' | 'low';

interface Actor {
  c: LoadedCharacter;
  rig: CharacterRig;
  target: THREE.Vector3;
  visible: boolean;
}

const LOBBY_SLOTS: Record<CharacterId, THREE.Vector3> = {
  luna: new THREE.Vector3(-0.74, 0, -0.35),
  valentina: new THREE.Vector3(0, 0, -0.35),
  kira: new THREE.Vector3(0.74, 0, -0.35),
};

function lobbySlot(id: CharacterId, sel: CharacterId): THREE.Vector3 {
  const i = lobbyOrder(sel).indexOf(id);
  return new THREE.Vector3((i - 1) * 0.74, 0, i === 1 ? 0.15 : -0.35);
}

/**
 * The TV's 3D stage: renderer, themed set, lighting, the three characters, camera moves and
 * impact effects. Owned by the TV React tree but runs its own render loop.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.05, 200);
  private actors = new Map<CharacterId, Actor>();
  private set: StageSet | null = null;
  private setFor: CharacterId | null = null;
  private lights: { key: THREE.DirectionalLight; rim: THREE.DirectionalLight; fill: THREE.HemisphereLight; spot: THREE.SpotLight };
  private view: StageView = 'lobby';
  private selected: CharacterId = 'luna';
  private focus: CharacterId | null = null;
  private camPos = new THREE.Vector3(0, 1.25, 5.4);
  private camTarget = new THREE.Vector3(0, 0.95, 0);
  private fov = { v: 32 };
  private shake = 0;
  private clock = new THREE.Clock();
  private t = 0;
  private raf = 0;
  private running = false;
  private particles: Particles;
  private confetti: Confetti;
  private frameWaiters: ((now: number) => void)[] = [];
  private slowMo = 1;
  private frameTimes: number[] = [];
  private pixelRatio: number;
  reducedMotion = false;
  onError?: (e: unknown) => void;

  constructor(
    private container: HTMLElement,
    readonly tier: QualityTier,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: tier !== 'low', powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, tier === 'high' ? 1.5 : tier === 'medium' ? 1 : 0.75);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = tier !== 'low';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    container.appendChild(this.renderer.domElement);

    const key = new THREE.DirectionalLight('#fff', 3);
    key.position.set(2.2, 4.5, 3.5);
    key.castShadow = tier !== 'low';
    key.shadow.mapSize.setScalar(tier === 'high' ? 2048 : 1024);
    key.shadow.camera.left = key.shadow.camera.bottom = -2.5;
    key.shadow.camera.right = key.shadow.camera.top = 2.5;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    const rim = new THREE.DirectionalLight('#f0f', 4);
    rim.position.set(-2.5, 3, -3);
    const fill = new THREE.HemisphereLight('#88f', '#311', 0.8);
    const spot = new THREE.SpotLight('#fff', 30, 14, 0.32, 0.6, 1.4);
    spot.position.set(0, 6.5, 3);
    spot.target.position.set(0, 0.6, 0);
    this.scene.add(key, rim, fill, spot, spot.target);
    this.lights = { key, rim, fill, spot };
    this.particles = new Particles(this.scene, tier === 'low' ? 60 : 160);
    this.confetti = new Confetti(this.scene, tier === 'low' ? 120 : 360);
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  private resize = () => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  async load(onProgress?: (done: number, total: number) => void): Promise<void> {
    let done = 0;
    const q = this.tier === 'low' ? 'low' : 'high';
    // Load the selected character first so the stage can appear quickly.
    const order = [this.selected, ...CHARACTER_IDS.filter((c) => c !== this.selected)];
    for (const id of order) {
      const c = await loadCharacter(id, q);
      const rig = new CharacterRig(id, c.root, c.bones);
      const slot = LOBBY_SLOTS[id].clone();
      c.root.position.copy(slot);
      this.scene.add(c.root);
      this.actors.set(id, { c, rig, target: slot, visible: true });
      onProgress?.(++done, order.length);
      if (id === this.selected) this.applyTheme(id);
    }
    this.layout(true);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.clock.start();
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.frame();
    };
    loop();
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** Renders exactly one frame (used by tests / screenshots with a stopped loop). */
  step(dt: number): void {
    this.advance(dt);
    this.renderer.render(this.scene, this.camera);
  }

  private frame() {
    const t0 = performance.now();
    const dt = Math.min(0.1, this.clock.getDelta());
    this.advance(dt);
    this.renderer.render(this.scene, this.camera);
    if (this.frameWaiters.length) {
      const now = performance.now();
      const w = this.frameWaiters;
      this.frameWaiters = [];
      w.forEach((fn) => fn(now));
    }
    this.adapt(performance.now() - t0, dt);
  }

  /** Lowers the render resolution if frames are consistently slow. */
  private adapt(cpuMs: number, dt: number) {
    this.frameTimes.push(Math.max(cpuMs, dt * 1000));
    if (this.frameTimes.length < 90) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes = [];
    if (avg > 26 && this.pixelRatio > 0.6) {
      this.pixelRatio = Math.max(0.6, this.pixelRatio * 0.85);
      this.renderer.setPixelRatio(this.pixelRatio);
      this.resize();
    }
  }

  private advance(dtRaw: number) {
    const dt = dtRaw * this.slowMo;
    this.t += dt;
    for (const a of this.actors.values()) {
      a.c.root.position.lerp(a.target, 1 - Math.exp(-dtRaw * 6));
      if (a.c.root.visible) a.rig.update(dt);
    }
    this.set?.update(this.t, dt);
    this.particles.update(dt);
    this.confetti.update(dtRaw);
    // Camera with shake.
    this.shake = Math.max(0, this.shake - dtRaw * 2.2);
    const s = this.reducedMotion ? 0 : this.shake * this.shake * 0.06;
    const n = this.t * 40;
    this.camera.position.set(this.camPos.x + Math.sin(n * 1.3) * s, this.camPos.y + Math.sin(n * 1.7 + 1) * s, this.camPos.z + Math.sin(n * 1.1 + 2) * s * 0.5);
    this.camera.lookAt(this.camTarget);
    if (Math.abs(this.camera.fov - this.fov.v) > 0.01) {
      this.camera.fov = this.fov.v;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Resolves on the first rendered frame after this call (latency measurement). */
  nextFrame(): Promise<number> {
    return new Promise((r) => this.frameWaiters.push(r));
  }

  private applyTheme(id: CharacterId) {
    if (this.setFor === id) return;
    const m = CHARACTERS[id];
    if (this.set) {
      this.scene.remove(this.set.group);
      this.set.dispose();
    }
    this.set = createSet(m, this.tier);
    this.scene.add(this.set.group);
    this.setFor = id;
    const L = this.lights;
    L.key.color.set(m.lighting.key);
    L.key.intensity = m.lighting.keyIntensity;
    L.rim.color.set(m.lighting.rim);
    L.rim.intensity = m.lighting.rimIntensity * 0.55;
    L.fill.color.set(m.lighting.fill);
    L.fill.groundColor.set(m.lighting.ambient);
    L.fill.intensity = 0.9;
    L.spot.color.set(m.palette.accent).lerp(new THREE.Color('#ffffff'), 0.7);
    this.scene.fog = new THREE.Fog(m.lighting.ambient, 18, 60);
  }

  setSelected(id: CharacterId): void {
    this.selected = id;
    this.focus = null;
    this.applyTheme(id);
    this.layout();
  }

  /** Highlight a character temporarily (host browsing in the lobby). */
  preview(id: CharacterId, kind: 'select' | 'voice' | 'reaction', score?: number): void {
    this.focus = id;
    this.applyTheme(id);
    this.layout();
    const a = this.actors.get(id);
    if (!a) return;
    if (kind === 'reaction') {
      a.rig.react((score ?? 600) / 999);
    } else {
      a.rig.setMode('select');
      setTimeout(() => a.rig.mode === 'select' && a.rig.setMode('idle'), 2600);
    }
  }

  setView(view: StageView, opts: { instant?: boolean } = {}): void {
    this.view = view;
    this.layout(opts.instant);
  }

  private layout(instant = false) {
    const sel = this.focus ?? this.selected;
    for (const [id, a] of this.actors) {
      let mode: RigMode = 'idle';
      let visible = true;
      const target = lobbySlot(id, sel);
      a.rig.facing = 0;
      if (this.view === 'lobby') {
        // (lobby: the highlighted character stands in the middle, slightly forward)
      } else {
        visible = id === this.selected;
        target.set(0, 0, 0);
        if (this.view === 'gameplay') {
          mode = 'ready';
          a.rig.facing = -Math.PI; // turned away from the camera behind her
        } else if (this.view === 'victory') mode = 'victory';
        else mode = 'cheer';
      }
      a.c.root.visible = visible;
      a.target.copy(target);
      if (instant) a.c.root.position.copy(target);
      if (a.rig.mode !== 'select' || this.view !== 'lobby') a.rig.setMode(mode);
    }
    const m = CHARACTERS[this.selected];
    let pos: THREE.Vector3;
    let tgt: THREE.Vector3;
    let fov: number;
    if (this.view === 'lobby') {
      pos = new THREE.Vector3(0, 1.12, 5.0);
      tgt = new THREE.Vector3(0, 0.8, 0);
      fov = 30;
    } else if (this.view === 'gameplay') {
      const side = m.reactions.idleStyle === 'cool' ? -1 : 1;
      pos = new THREE.Vector3(0.42 * side, 1.18, -2.5);
      tgt = new THREE.Vector3(0.04 * side, 1.0, 0);
      fov = m.camera.gameplay.fov;
    } else if (this.view === 'victory') {
      pos = new THREE.Vector3(0.6, 1.35, 3.6);
      tgt = new THREE.Vector3(0, 1.05, 0);
      fov = 34;
    } else {
      pos = new THREE.Vector3(-1.2, 1.4, 4.4);
      tgt = new THREE.Vector3(0, 1.0, 0);
      fov = 30;
    }
    // Keep the key light on the camera side: in the rear gameplay view the lights are mirrored.
    const behind = this.view === 'gameplay';
    this.lights.key.position.set(behind ? -1.8 : 2.2, 4.5, behind ? -3.5 : 3.5);
    this.lights.rim.position.set(behind ? 2.5 : -2.5, 3, behind ? 3 : -3);
    this.lights.spot.position.set(0, 6.5, behind ? -3 : 3);
    this.lights.spot.target.position.set(0, 0.6, 0);
    const d = instant || this.reducedMotion ? 0 : 1.6;
    gsap.to(this.camPos, { x: pos.x, y: pos.y, z: pos.z, duration: d, ease: 'power3.inOut' });
    gsap.to(this.camTarget, { x: tgt.x, y: tgt.y, z: tgt.z, duration: d, ease: 'power3.inOut' });
    gsap.to(this.fov, { v: fov, duration: d, ease: 'power2.inOut' });
  }

  /** Instant hit reaction (on the low-latency impact event, before the score arrives). */
  impact(intensity: number): void {
    const a = this.actors.get(this.selected);
    a?.rig.react(intensity);
    this.shake = Math.min(1, 0.25 + intensity * 0.9);
    this.set?.pulse(0.3 + intensity * 0.7);
    this.particles.burst(new THREE.Vector3(0, 0.95, -0.12), intensity, CHARACTERS[this.selected].palette.glow);
    if (!this.reducedMotion) {
      const base = this.fov.v;
      gsap.fromTo(this.fov, { v: base - 2.5 * intensity }, { v: base, duration: 0.5, ease: 'power2.out', overwrite: true });
    }
  }

  /** Final score known: category-specific follow-up. */
  result(score: number, color: string): void {
    const intensity = score / 999;
    this.set?.pulse(intensity);
    if (score >= 950 && !this.reducedMotion) {
      this.slowMo = 0.35;
      gsap.to(this, { slowMo: 1, duration: 1.4, delay: 0.5, ease: 'power2.in' });
      this.confetti.burst(color, 0.7);
    }
    if (score >= 800) this.particles.burst(new THREE.Vector3(0, 1.1, -0.1), 1, color);
  }

  celebrate(color = '#ffd23f'): void {
    this.confetti.burst(color, 1);
    this.set?.pulse(1);
  }

  mood(mood: Parameters<CharacterRig['setMood']>[0], seconds = 2): void {
    this.actors.get(this.selected)?.rig.setMood(mood, seconds);
  }

  rigMode(mode: RigMode): void {
    this.actors.get(this.selected)?.rig.setMode(mode);
  }

  dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.resize);
    for (const a of this.actors.values()) a.c.dispose();
    this.set?.dispose();
    this.particles.dispose();
    this.confetti.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/** Sparkle burst (stars) on impact. */
class Particles {
  private mesh: THREE.InstancedMesh;
  private vel: THREE.Vector3[] = [];
  private pos: THREE.Vector3[] = [];
  private life: number[] = [];
  private dummy = new THREE.Object3D();
  private next = 0;
  private color = new THREE.Color();
  constructor(scene: THREE.Scene, private count: number) {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.4 : 1;
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    const geo = new THREE.ShapeGeometry(shape);
    geo.scale(0.03, 0.03, 0.03);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ toneMapped: false, side: THREE.DoubleSide, transparent: true }), count);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < count; i++) {
      this.vel.push(new THREE.Vector3());
      this.pos.push(new THREE.Vector3());
      this.life.push(0);
      this.mesh.setColorAt(i, this.color.set('#ffffff'));
    }
    this.hideAll();
    scene.add(this.mesh);
  }
  private hideAll() {
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.count; i++) this.mesh.setMatrixAt(i, this.dummy.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  burst(at: THREE.Vector3, intensity: number, color: string) {
    const n = Math.round(10 + intensity * 50);
    const rnd = mulberry(Math.floor(Math.random() * 1e9));
    for (let k = 0; k < n; k++) {
      const i = this.next++ % this.count;
      this.pos[i]!.copy(at).add(new THREE.Vector3((rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.2, 0));
      const a = rnd() * Math.PI * 2;
      const sp = 0.8 + rnd() * 2.2 * (0.4 + intensity);
      this.vel[i]!.set(Math.cos(a) * sp, Math.abs(Math.sin(a)) * sp * 0.9 + 0.6, (rnd() - 0.8) * sp * 0.6);
      this.life[i] = 0.7 + rnd() * 0.6;
      this.color.set(rnd() < 0.35 ? '#ffffff' : color);
      this.mesh.setColorAt(i, this.color);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
  update(dt: number) {
    let any = false;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i]! <= 0) continue;
      any = true;
      this.life[i]! -= dt;
      const v = this.vel[i]!;
      v.y -= 3.5 * dt;
      v.multiplyScalar(1 - dt * 1.2);
      this.pos[i]!.addScaledVector(v, dt);
      this.dummy.position.copy(this.pos[i]!);
      this.dummy.rotation.set(0, Math.PI, this.life[i]! * 6);
      this.dummy.scale.setScalar(Math.max(0, Math.min(1, this.life[i]! * 2)));
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }
  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** Falling confetti for wins and legendary scores. */
class Confetti {
  private mesh: THREE.InstancedMesh;
  private p: { pos: THREE.Vector3; vel: THREE.Vector3; rot: THREE.Euler; spin: THREE.Vector3; life: number }[] = [];
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();
  private active = false;
  constructor(scene: THREE.Scene, private count: number) {
    const geo = new THREE.PlaneGeometry(0.035, 0.06);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), count);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < count; i++) {
      this.p.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(), life: 0 });
      this.mesh.setColorAt(i, this.color.set('#fff'));
    }
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < count; i++) this.mesh.setMatrixAt(i, this.dummy.matrix);
    scene.add(this.mesh);
  }
  burst(color: string, amount: number) {
    const palette = [color, '#ff2e63', '#3fe0d0', '#ffd23f', '#ffffff', '#b78cff'];
    const n = Math.round(this.count * amount);
    for (let i = 0; i < n; i++) {
      const q = this.p[i]!;
      q.pos.set((Math.random() - 0.5) * 4, 2.6 + Math.random() * 1.5, (Math.random() - 0.5) * 3);
      q.vel.set((Math.random() - 0.5) * 0.6, -0.3 - Math.random() * 0.6, (Math.random() - 0.5) * 0.4);
      q.spin.set(Math.random() * 8, Math.random() * 8, Math.random() * 8);
      q.life = 4 + Math.random() * 2;
      this.mesh.setColorAt(i, this.color.set(palette[i % palette.length]!));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.active = true;
  }
  update(dt: number) {
    if (!this.active) return;
    let any = false;
    for (let i = 0; i < this.count; i++) {
      const q = this.p[i]!;
      if (q.life <= 0) {
        this.dummy.scale.setScalar(0);
      } else {
        any = true;
        q.life -= dt;
        q.pos.addScaledVector(q.vel, dt);
        q.pos.x += Math.sin(q.life * 3 + i) * dt * 0.3;
        q.rot.x += q.spin.x * dt;
        q.rot.y += q.spin.y * dt;
        this.dummy.position.copy(q.pos);
        this.dummy.rotation.copy(q.rot);
        this.dummy.scale.setScalar(q.pos.y < -0.1 ? 0 : 1);
      }
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.active = any;
  }
  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
