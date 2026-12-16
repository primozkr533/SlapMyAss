import type { MotionSample, Vec3 } from './types.js';

/**
 * Synthetic motion fixtures.
 *
 * These are physically motivated *synthetic* signals (not recordings from real phones):
 * a controlled swing is modelled as a minimum-jerk point-to-point movement, whose
 * acceleration has one accelerating lobe followed by an equal stopping lobe.
 * Imperfect swings add asymmetry (weak stop), follow-through, ringing and noise.
 * They are used for unit tests, server bots, the demo mode and the Playwright simulator.
 */

export type FixtureKind =
  | 'stationary'
  | 'handling'
  | 'walking'
  | 'weak'
  | 'medium'
  | 'strong'
  | 'precise'
  | 'uncontrolled'
  | 'shaking'
  | 'rotation'
  | 'interrupted';

export interface SwingParams {
  /** Travel distance (m) of the phone during the swing. */
  distance: number;
  /** Movement time (s). */
  duration: number;
  /** 1 = perfect stop, 0.4 = the stopping lobe carries only 40 % of the braking impulse within the gesture. */
  stopQuality: number;
  /** Post-gesture ringing amplitude as a fraction of the peak. */
  ringing: number;
  /** Additive sensor noise (m/s^2 RMS). */
  noise: number;
  /** Time (ms) of gesture onset, relative to the start of the trace. */
  onsetMs: number;
  /** Jitter as a fraction of the sample interval. */
  jitter?: number;
}

export interface FixtureOptions {
  rateHz?: number;
  seed?: number;
  /** Total trace length (ms). */
  lengthMs?: number;
  /** Provide OS linear acceleration (otherwise only acc-including-gravity). */
  linear?: boolean;
  rotation?: boolean;
  /** Device orientation: gravity vector in the device frame. */
  gravity?: Vec3;
  /** Start timestamp. */
  t0?: number;
  /** Override swing parameters. */
  swing?: Partial<SwingParams>;
}

function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  const u = Math.max(1e-9, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Minimum-jerk acceleration at normalised time tau in [0,1] for distance D and duration T. */
function minJerkAcc(tau: number, D: number, T: number): number {
  if (tau < 0 || tau > 1) return 0;
  return (D / (T * T)) * (60 * tau - 180 * tau * tau + 120 * tau * tau * tau);
}

export const SWING_PRESETS: Record<'weak' | 'medium' | 'strong' | 'precise' | 'uncontrolled', SwingParams> = {
  weak: { distance: 0.22, duration: 0.36, stopQuality: 0.7, ringing: 0.08, noise: 0.25, onsetMs: 700 },
  medium: { distance: 0.4, duration: 0.33, stopQuality: 0.82, ringing: 0.06, noise: 0.25, onsetMs: 700 },
  strong: { distance: 0.8, duration: 0.27, stopQuality: 0.8, ringing: 0.09, noise: 0.3, onsetMs: 700 },
  precise: { distance: 0.56, duration: 0.31, stopQuality: 1, ringing: 0.01, noise: 0.15, onsetMs: 700 },
  uncontrolled: { distance: 1.25, duration: 0.24, stopQuality: 0.35, ringing: 0.25, noise: 0.5, onsetMs: 700 },
};

/** Generates the axial acceleration of a swing at time t (ms, relative to onset). */
function swingAcc(tMs: number, p: SwingParams): number {
  const T = p.duration;
  const tau = tMs / 1000 / T;
  if (tau < 0) return 0;
  let a = 0;
  if (tau <= 0.5) a = minJerkAcc(tau, p.distance, T);
  else if (tau <= 1) {
    // Braking lobe scaled by stop quality; the missing impulse is spread as slow follow-through.
    a = minJerkAcc(tau, p.distance, T) * p.stopQuality;
  }
  if (p.stopQuality < 1 && tau > 0.5) {
    const missing = (1 - p.stopQuality) * (p.distance / (T * T)) * 1.875 * T; // impulse of the braking lobe * (1-q)
    const ftT = 0.55; // follow-through decay seconds
    const tt = (tMs / 1000) - 0.5 * T;
    a -= (missing / ftT) * Math.exp(-tt / ftT) * 0.9;
  }
  if (tau > 1 && p.ringing > 0) {
    const peak = 5.77 * p.distance / (T * T);
    const tt = tMs / 1000 - T;
    a += p.ringing * peak * Math.exp(-tt / 0.12) * Math.sin(2 * Math.PI * 7 * tt);
  }
  return a;
}

export function generateFixture(kind: FixtureKind, opts: FixtureOptions = {}): MotionSample[] {
  const rateHz = opts.rateHz ?? 60;
  const r = rng(opts.seed ?? 7);
  const lengthMs = opts.lengthMs ?? 2200;
  const linear = opts.linear ?? true;
  const rotation = opts.rotation ?? true;
  const grav: Vec3 = opts.gravity ?? [0.4, 9.6, 1.9];
  const t0 = opts.t0 ?? 1000;
  const dtNom = 1000 / rateHz;
  const preset =
    kind === 'weak' || kind === 'medium' || kind === 'strong' || kind === 'precise' || kind === 'uncontrolled'
      ? SWING_PRESETS[kind]
      : kind === 'interrupted'
        ? SWING_PRESETS.medium
        : null;
  const swing: SwingParams | null = preset ? { ...preset, ...opts.swing } : opts.swing ? { ...SWING_PRESETS.medium, ...opts.swing } as SwingParams : null;
  const jitter = swing?.jitter ?? 0.15;
  // Swing axis (device frame) - mostly along -Z (screen normal) with some Y.
  const axis: Vec3 = normalize([0.15, -0.35, -0.92]);
  const perp: Vec3 = normalize([0.95, 0.1, 0.1]);
  const out: MotionSample[] = [];
  let t = 0;
  const noise = swing?.noise ?? 0.2;
  while (t <= lengthMs) {
    let a: [number, number, number] = [gauss(r) * noise, gauss(r) * noise, gauss(r) * noise];
    let rotMag = Math.abs(gauss(r)) * 3;
    switch (kind) {
      case 'stationary':
        a = [gauss(r) * 0.05, gauss(r) * 0.05, gauss(r) * 0.05];
        rotMag = Math.abs(gauss(r)) * 0.5;
        break;
      case 'handling': {
        // Picking the phone up, looking at it, turning it: slow, bounded movements.
        const f = 0.9;
        a[0] += 2.2 * Math.sin(2 * Math.PI * f * (t / 1000)) + 1.1 * Math.sin(2 * Math.PI * 2.3 * (t / 1000) + 1);
        a[1] += 1.8 * Math.sin(2 * Math.PI * 1.4 * (t / 1000) + 0.4);
        a[2] += 2.4 * Math.sin(2 * Math.PI * 0.7 * (t / 1000) + 2.1);
        rotMag += 60 + 40 * Math.sin(t / 300);
        break;
      }
      case 'walking': {
        const step = (t / 1000) * 1.9;
        const ph = step - Math.floor(step);
        const bump = Math.exp(-((ph - 0.15) ** 2) / 0.004) * 5.2;
        a[1] += bump - 1.2;
        a[2] += 1.4 * Math.sin(2 * Math.PI * 0.95 * (t / 1000));
        rotMag += 25;
        break;
      }
      case 'shaking': {
        const s = 15 * Math.sin(2 * Math.PI * 6.5 * (t / 1000));
        a = [a[0] + s * axis[0], a[1] + s * axis[1], a[2] + s * axis[2]];
        rotMag += 250 * Math.abs(Math.cos(2 * Math.PI * 6.5 * (t / 1000)));
        break;
      }
      case 'rotation': {
        const tt = (t - 700) / 1000;
        const env = tt > 0 && tt < 0.6 ? Math.sin((Math.PI * tt) / 0.6) : 0;
        rotMag += 420 * env;
        a[0] += 2.5 * env;
        break;
      }
      default: {
        if (swing) {
          const tt = t - swing.onsetMs;
          const ax = swingAcc(tt, swing);
          const T = swing.duration * 1000;
          const centripetal = tt > 0 && tt < T ? 0.3 * Math.abs(ax) * Math.sin((Math.PI * tt) / T) : 0;
          a = [
            a[0] + ax * axis[0] + centripetal * perp[0],
            a[1] + ax * axis[1] + centripetal * perp[1],
            a[2] + ax * axis[2] + centripetal * perp[2],
          ];
          if (tt > 0 && tt < T * 1.2) rotMag += 650 * Math.sin((Math.PI * Math.min(tt, T)) / T) * Math.min(1, swing.distance / 0.5);
        }
      }
    }
    const tick = t0 + t;
    const interrupted = kind === 'interrupted' && t > 760 && t < 990;
    if (!interrupted) {
      const lin: Vec3 = [a[0], a[1], a[2]];
      const acc: Vec3 = [a[0] + grav[0], a[1] + grav[1], a[2] + grav[2]];
      const rot: Vec3 = [rotMag * 0.7, rotMag * 0.6, rotMag * 0.38];
      out.push({ t: tick, lin: linear ? lin : null, acc, rot: rotation ? rot : null });
    }
    t += dtNom * (1 + (r() - 0.5) * 2 * jitter);
  }
  return out;
}

/**
 * Random swing parameters for a simulated player of a given skill (0..1).
 * Higher skill => closer to the "precise" sweet spot, better stop, less ringing.
 */
export function randomSwing(rand: () => number, skill: number): SwingParams {
  const s = Math.max(0, Math.min(1, skill));
  const spread = 1 - s;
  const targetD = 0.56;
  return {
    distance: Math.max(0.16, Math.min(1.4, targetD * Math.exp(gauss(rand) * (0.05 + 0.6 * spread)))),
    duration: Math.max(0.2, Math.min(0.5, 0.31 + gauss(rand) * (0.01 + 0.09 * spread))),
    stopQuality: Math.max(0.3, Math.min(1, 1 - Math.abs(gauss(rand)) * (0.02 + 0.45 * spread))),
    ringing: Math.max(0, Math.abs(gauss(rand)) * (0.005 + 0.22 * spread)),
    noise: 0.12 + 0.9 * spread * rand(),
    onsetMs: 700,
  };
}

function normalize(v: Vec3): Vec3 {
  const m = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / m, v[1] / m, v[2] / m];
}
