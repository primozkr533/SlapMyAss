import * as THREE from 'three';
import type { CharacterId } from '@sma/shared';

/**
 * Procedural animation for the generated characters.
 *
 * The GLB skeletons are bind-posed with identity rotations, so every bone can be driven by
 * additive Euler offsets on top of its rest transform. All motion here is code-driven:
 * layered idle (breathing, weight shift, personality loops), blinking, look-at, facial
 * expressions, and reactions with damped springs for secondary motion (hips, hair, body
 * bounce). Spring amplitudes are hard-clamped so reactions stay comedic and never distort
 * the model.
 */

export type RigMood = 'neutral' | 'smile' | 'grin' | 'surprised' | 'laugh' | 'pout' | 'smirk' | 'wince';
export type RigMode = 'idle' | 'select' | 'ready' | 'turnedAway' | 'victory' | 'eliminated' | 'cheer';

interface BoneRest {
  bone: THREE.Object3D;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

class Spring {
  x = 0;
  v = 0;
  constructor(
    public k: number,
    public d: number,
    public limit = Infinity,
  ) {}
  impulse(v: number) {
    this.v += v;
  }
  step(target: number, dt: number) {
    const a = -this.k * (this.x - target) - this.d * this.v;
    this.v += a * dt;
    this.x += this.v * dt;
    if (this.x > this.limit) {
      this.x = this.limit;
      this.v = Math.min(0, this.v);
    } else if (this.x < -this.limit) {
      this.x = -this.limit;
      this.v = Math.max(0, this.v);
    }
    return this.x;
  }
}

interface Personality {
  /** Idle loop flavour. */
  style: 'bouncy' | 'cool' | 'warmup';
  bob: number;
  sway: number;
  tempo: number;
  lookBackSide: 1 | -1;
}

const PERSONALITY: Record<CharacterId, Personality> = {
  luna: { style: 'bouncy', bob: 1.25, sway: 1.1, tempo: 1.15, lookBackSide: 1 },
  valentina: { style: 'cool', bob: 0.6, sway: 1.35, tempo: 0.78, lookBackSide: -1 },
  kira: { style: 'warmup', bob: 1.0, sway: 0.8, tempo: 1.3, lookBackSide: 1 },
};

const MOODS: Record<RigMood, { jaw: number; corner: number; cornerX: number; brow: number; lid: number }> = {
  neutral: { jaw: 0, corner: 0.0006, cornerX: 0, brow: 0, lid: 0.05 },
  smile: { jaw: 0.02, corner: 0.0022, cornerX: 0.0012, brow: 0.0008, lid: 0.1 },
  grin: { jaw: 0.06, corner: 0.003, cornerX: 0.0018, brow: 0.0012, lid: 0.16 },
  surprised: { jaw: 0.16, corner: -0.0004, cornerX: -0.0012, brow: 0.003, lid: -0.12 },
  laugh: { jaw: 0.14, corner: 0.0032, cornerX: 0.002, brow: 0.0016, lid: 0.3 },
  pout: { jaw: 0.0, corner: -0.0016, cornerX: -0.0008, brow: -0.0012, lid: 0.12 },
  smirk: { jaw: 0.01, corner: 0.0018, cornerX: 0.001, brow: 0.0006, lid: 0.2 },
  wince: { jaw: 0.05, corner: -0.0006, cornerX: 0.0012, brow: -0.002, lid: 0.45 },
};

const tmpE = new THREE.Euler();
const tmpQ = new THREE.Quaternion();

export class CharacterRig {
  private rest = new Map<string, BoneRest>();
  private t = Math.random() * 10;
  private p: Personality;
  mode: RigMode = 'idle';
  private modeT = 0;
  /** 0..1 blend for turning the back to the camera. */
  private turn = new Spring(30, 11);
  private hipBounce = new Spring(140, 9, 0.06);
  private hipSway = new Spring(90, 7, 0.14);
  private glute = new Spring(260, 7, 0.012);
  private bodyLean = new Spring(70, 9, 0.25);
  private hair = [new Spring(60, 4, 0.5), new Spring(50, 3.5, 0.6), new Spring(40, 3, 0.7)];
  private hairSide = [new Spring(55, 4, 0.4), new Spring(45, 3.5, 0.5), new Spring(35, 3, 0.6)];
  private lookBack = new Spring(26, 10);
  private mood: RigMood = 'neutral';
  private moodBlend = { jaw: 0, corner: 0, cornerX: 0, brow: 0, lid: 0 };
  private moodUntil = 0;
  private blinkAt = 1.5;
  private blinkT = -1;
  private gaze = new THREE.Vector2();
  private gazeTarget = new THREE.Vector2();
  private nextSaccade = 0.6;
  private reactT = -1;
  private reactIntensity = 0;
  /** World-space yaw of the character when facing the camera. */
  facing = 0;
  /** Extra intensity multiplier from settings ("reduced motion" = 0.4). */
  motionScale = 1;

  constructor(
    public readonly id: CharacterId,
    public readonly root: THREE.Object3D,
    bones: Map<string, THREE.Object3D>,
  ) {
    this.p = PERSONALITY[id];
    for (const [name, bone] of bones) {
      this.rest.set(name, { bone, pos: bone.position.clone(), quat: bone.quaternion.clone() });
    }
  }

  setMode(mode: RigMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.modeT = 0;
    if (mode === 'select') this.setMood('grin', 1.6);
    if (mode === 'victory') this.setMood('laugh', 3);
    if (mode === 'eliminated') this.setMood('pout', 3);
    if (mode === 'ready') this.setMood('smirk', 2);
  }

  setMood(mood: RigMood, seconds = 2) {
    this.mood = mood;
    this.moodUntil = this.t + seconds;
  }

  /**
   * Hit reaction. intensity 0..1 maps the score category to motion amplitude.
   * Larger hits: bigger hip bounce, forward stumble-step lean, look back with laugh.
   */
  react(intensity: number) {
    const i = Math.max(0.05, Math.min(1, intensity)) * this.motionScale;
    this.reactT = 0;
    this.reactIntensity = i;
    this.hipBounce.impulse(-0.35 - 0.9 * i);
    this.glute.impulse(-0.22 - 0.45 * i);
    this.hipSway.impulse((Math.random() < 0.5 ? -1 : 1) * (0.4 + 1.2 * i));
    this.bodyLean.impulse(0.6 + 2.2 * i);
    for (const h of this.hair) h.impulse(1.2 + 4 * i);
    for (const h of this.hairSide) h.impulse((Math.random() - 0.5) * 4 * i);
    const mood: RigMood = i < 0.2 ? 'smirk' : i < 0.45 ? 'surprised' : i < 0.8 ? 'grin' : 'laugh';
    this.setMood(mood, 2.4);
  }

  private set(name: string, rx: number, ry: number, rz: number, dx = 0, dy = 0, dz = 0) {
    const r = this.rest.get(name);
    if (!r) return;
    tmpE.set(rx, ry, rz, 'YXZ');
    tmpQ.setFromEuler(tmpE);
    r.bone.quaternion.copy(r.quat).multiply(tmpQ);
    r.bone.position.set(r.pos.x + dx, r.pos.y + dy, r.pos.z + dz);
  }

  update(dtRaw: number) {
    const dt = Math.min(0.05, Math.max(0.0001, dtRaw));
    this.t += dt;
    this.modeT += dt;
    const t = this.t;
    const p = this.p;
    const ms = this.motionScale;
    const tempo = p.tempo;

    // --- Mode targets --------------------------------------------------------------------------
    const away = this.mode === 'ready' || this.mode === 'turnedAway';
    const turn = this.turn.step(away ? 1 : 0, dt);
    const lookBackTarget = away ? (this.reactT >= 0 && this.reactT < 2.6 ? 1 : this.mode === 'ready' ? 0.75 : 0.35) : 0;
    const lookBack = this.lookBack.step(lookBackTarget, dt);

    // --- Idle layers ---------------------------------------------------------------------------
    const breathe = Math.sin(t * 1.6) * 0.5 + 0.5;
    const shift = Math.sin(t * 0.45 * tempo);
    let bob: number;
    let hipYaw = 0;
    let armSwing = 0;
    let stretch = 0;
    if (p.style === 'bouncy') {
      bob = Math.abs(Math.sin(t * 2.6 * tempo)) * 0.012 * p.bob;
      hipYaw = Math.sin(t * 1.3 * tempo) * 0.06;
      armSwing = Math.sin(t * 2.6 * tempo) * 0.08;
    } else if (p.style === 'cool') {
      bob = Math.sin(t * 1.1) * 0.004;
      hipYaw = Math.sin(t * 0.55) * 0.05;
    } else {
      // Warm-up: shoulder rolls and occasional side stretch.
      bob = Math.max(0, Math.sin(t * 3.2)) * 0.008;
      stretch = Math.max(0, Math.sin(t * 0.35)) ** 6;
      armSwing = Math.sin(t * 3.2) * 0.05;
    }
    bob *= ms;

    // --- Springs ----------------------------------------------------------------------------------
    const hipB = this.hipBounce.step(0, dt);
    const hipS = this.hipSway.step(0, dt);
    const gl = this.glute.step(0, dt);
    const lean = this.bodyLean.step(0, dt);
    if (this.reactT >= 0) {
      this.reactT += dt;
      if (this.reactT > 3) this.reactT = -1;
    }

    // --- Root / hips -------------------------------------------------------------------------
    const hipShift = shift * 0.018 * p.sway * ms;
    const yaw = this.facing + Math.PI * turn;
    this.root.rotation.set(0, yaw + hipYaw * 0.3 * (1 - turn), 0);
    const reacting = this.reactT >= 0 ? Math.exp(-this.reactT * 1.6) : 0;
    this.set('root', 0, 0, 0, 0, 0, 0);
    this.set('hips', -lean * 0.35 + hipB * 0.6, hipYaw * 0.5 + hipS * 0.4, shift * 0.04 * p.sway * ms + hipS * 0.5, hipShift, bob + hipB * 0.25, 0);
    this.set('spine', lean * 0.25 + breathe * 0.01, -hipYaw * 0.3, -shift * 0.03 * ms - stretch * 0.18);
    const lookYaw = lookBack * 1.05 * p.lookBackSide;
    this.set('chest', lean * 0.25 + breathe * 0.018, lookYaw * 0.32 - hipYaw * 0.2, -shift * 0.02 * ms - stretch * 0.12);
    this.set('neck', -lean * 0.15, lookYaw * 0.3, 0);

    // Head: look-at plus look-back over the shoulder.
    if (t > this.nextSaccade) {
      this.nextSaccade = t + 0.7 + Math.random() * 2.2;
      this.gazeTarget.set((Math.random() - 0.5) * 0.35, (Math.random() - 0.5) * 0.15);
    }
    this.gaze.lerp(this.gazeTarget, 1 - Math.exp(-dt * 18));
    const headTilt = this.mode === 'select' ? Math.sin(this.modeT * 3) * 0.08 * Math.exp(-this.modeT) + 0.1 : 0;
    this.set('head', -lean * 0.2 + this.gaze.y * 0.3 + Math.sin(t * 0.7) * 0.02, lookYaw * 0.45 + this.gaze.x * 0.3, headTilt * p.lookBackSide + Math.sin(t * 0.5) * 0.02 * ms);
    for (const s of ['L', 'R']) this.set(`eye${s}`, -this.gaze.y * 0.5, this.gaze.x * 0.6 + lookBack * 0.25 * p.lookBackSide, 0);

    // --- Glutes (bounded jiggle; translation only, ~1 cm max) ----------------------------------
    this.set('gluteL', 0, 0, 0, 0, gl * 0.6, -gl * 0.4);
    this.set('gluteR', 0, 0, 0, 0, gl * 0.6, -gl * 0.4);

    // --- Arms --------------------------------------------------------------------------------
    this.applyArms(armSwing, stretch, breathe, reacting, turn);

    // --- Legs: counter the hip rotation so feet stay planted ---------------------------------------
    const hipRx = -lean * 0.35 + hipB * 0.6;
    const hipRz = shift * 0.04 * p.sway * ms + hipS * 0.5;
    const knee = Math.max(0, bob * 6 + Math.max(0, -hipB) * 2.2);
    for (const [s, sx] of [['L', 1], ['R', -1]] as const) {
      const weight = sx * shift > 0 ? 1 : 0.3;
      this.set(`thigh${s}`, -hipRx - knee * 0.6, -hipYaw * 0.5, -hipRz + sx * 0.02, 0, 0, 0);
      this.set(`shin${s}`, knee * 1.2 * weight + 0.02, 0, 0);
      this.set(`foot${s}`, -knee * 0.6 * weight, 0, 0);
    }

    // --- Hair --------------------------------------------------------------------------------
    const headMotion = lean * 0.6 + hipB * 2;
    for (let i = 0; i < 3; i++) {
      const hx = this.hair[i]!.step(headMotion * (0.4 + i * 0.2) + Math.sin(t * 1.3 + i) * 0.02, dt);
      const hz = this.hairSide[i]!.step(-hipS * (0.6 + i * 0.3) + Math.sin(t * 0.9 + i * 0.7) * 0.03, dt);
      const name = this.rest.has('hair1') ? `hair${i + 1}` : `pony${i + 1}`;
      this.set(name, hx * 0.35, 0, hz * 0.5);
    }

    // --- Face ----------------------------------------------------------------------------------
    const mood = t < this.moodUntil ? this.mood : this.mode === 'idle' || this.mode === 'select' ? 'smile' : this.mode === 'eliminated' ? 'pout' : 'neutral';
    const m = MOODS[mood];
    const f = 1 - Math.exp(-dt * 10);
    const mb = this.moodBlend;
    mb.jaw += (m.jaw - mb.jaw) * f;
    mb.corner += (m.corner - mb.corner) * f;
    mb.cornerX += (m.cornerX - mb.cornerX) * f;
    mb.brow += (m.brow - mb.brow) * f;
    mb.lid += (m.lid - mb.lid) * f;
    const talk = mood === 'laugh' ? Math.max(0, Math.sin(t * 16)) * 0.05 : 0;
    this.set('jaw', mb.jaw + talk, 0, 0);
    this.set('mouthL', 0, 0, 0, mb.cornerX, mb.corner, 0);
    this.set('mouthR', 0, 0, 0, -mb.cornerX, mb.corner, 0);
    this.set('browL', 0, 0, 0, 0, mb.brow, 0);
    this.set('browR', 0, 0, 0, 0, mb.brow, 0);

    // Blink: ~every 2-5 s, 140 ms close/open.
    if (t > this.blinkAt && this.blinkT < 0) this.blinkT = 0;
    let blink = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      blink = Math.sin(Math.min(1, this.blinkT / 0.16) * Math.PI);
      if (this.blinkT > 0.16) {
        this.blinkT = -1;
        this.blinkAt = t + 2 + Math.random() * 3.5;
      }
    }
    const lid = Math.min(1.05, Math.max(-0.15, mb.lid + blink * (1 - mb.lid)));
    this.set('lidL', lid * 0.9, 0, 0);
    this.set('lidR', lid * 0.9, 0, 0);
  }

  private applyArms(swing: number, stretch: number, breathe: number, reacting: number, turn: number) {
    const mt = this.modeT;
    for (const [s, sx] of [['L', 1], ['R', -1]] as const) {
      let ux = swing * sx * 0.5;
      let uz = sx * 0.05 + breathe * 0.01 * sx;
      let fx = -0.12;
      let fz = 0;
      if (this.mode === 'select' && sx === 1) {
        // Wave hello with the left arm.
        const w = Math.min(1, mt * 3) * Math.max(0, 1 - Math.max(0, mt - 1.8) * 2);
        uz += w * 2.2;
        ux += w * -0.2;
        fz += w * (0.9 + Math.sin(mt * 10) * 0.35);
      } else if (this.mode === 'victory') {
        const w = Math.min(1, mt * 2.5);
        uz += sx * w * 2.6;
        fz += sx * w * 0.5 + Math.sin(mt * 6 + sx) * 0.15 * w;
      } else if (this.mode === 'cheer') {
        const w = Math.min(1, mt * 4) * (0.6 + 0.4 * Math.abs(Math.sin(mt * 5)));
        uz += sx * w * 2.3;
      } else if (this.mode === 'eliminated') {
        // Shrug.
        const w = Math.min(1, mt * 2) * (mt < 2.2 ? 1 : Math.max(0, 1 - (mt - 2.2)));
        uz += sx * w * 0.35;
        fx += -w * 1.2;
        fz += sx * w * -0.5;
      } else if (turn > 0.5) {
        // Turned away: hands on knees-ish pose leaning slightly, playful.
        ux += -0.15 * turn;
        fx += -0.35 * turn;
        uz += sx * 0.12 * turn;
      }
      if (stretch > 0 && sx === 1) {
        uz += stretch * 2.6;
        fz += stretch * 0.6;
      }
      if (reacting > 0) {
        uz += sx * reacting * 0.5;
        ux += -reacting * 0.3;
      }
      this.set(`clavicle${s}`, 0, 0, sx * (uz > 1.2 ? (uz - 1.2) * 0.15 : 0));
      this.set(`upperArm${s}`, ux, 0, uz);
      this.set(`foreArm${s}`, fx, 0, fz);
      this.set(`hand${s}`, 0, 0, sx * 0.05);
    }
  }
}
