import { generateFixture, type FixtureKind, type MotionSample } from '@sma/motion-engine';

/**
 * Sensor input for the phone controller.
 *
 * `DeviceMotionSource` wraps the browser DeviceMotion API (iOS 13+ needs an explicit
 * permission request from a user gesture). `SimMotionSource` (`?sim=1`) streams synthetic
 * fixtures at 60 Hz so the full pipeline can be exercised on desktops and in automated tests.
 * Only motion sensors are used: no camera, microphone or location.
 */

export type PermissionState = 'unknown' | 'granted' | 'denied' | 'unsupported' | 'insecure';

export interface MotionSource {
  readonly kind: 'device' | 'sim';
  start(onSample: (s: MotionSample) => void): void;
  stop(): void;
}

type DMEWithPermission = typeof DeviceMotionEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

export function motionSupport(): PermissionState {
  if (!window.isSecureContext) return 'insecure';
  if (typeof DeviceMotionEvent === 'undefined') return 'unsupported';
  return 'unknown';
}

export function needsPermissionPrompt(): boolean {
  return typeof DeviceMotionEvent !== 'undefined' && typeof (DeviceMotionEvent as DMEWithPermission).requestPermission === 'function';
}

/** Must be called synchronously inside a click/tap handler on iOS. */
export async function requestMotionPermission(): Promise<PermissionState> {
  const base = motionSupport();
  if (base !== 'unknown') return base;
  const D = DeviceMotionEvent as DMEWithPermission;
  if (typeof D.requestPermission === 'function') {
    try {
      const r = await D.requestPermission();
      return r === 'granted' ? 'granted' : 'denied';
    } catch {
      return 'denied';
    }
  }
  return 'granted';
}

/** Resolves true if real sensor events arrive within `ms` (desktop browsers expose the API but never fire it). */
export function probeSensors(ms = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let got = false;
    const on = (e: DeviceMotionEvent) => {
      const a = e.accelerationIncludingGravity ?? e.acceleration;
      if (a && (a.x !== null || a.y !== null || a.z !== null)) {
        got = true;
        cleanup();
        resolve(true);
      }
    };
    const cleanup = () => window.removeEventListener('devicemotion', on);
    window.addEventListener('devicemotion', on);
    setTimeout(() => {
      cleanup();
      if (!got) resolve(false);
    }, ms);
  });
}

const v3 = (a: DeviceMotionEventAcceleration | null): [number, number, number] | null =>
  a && a.x !== null && a.y !== null && a.z !== null ? [a.x, a.y, a.z] : null;

export class DeviceMotionSource implements MotionSource {
  readonly kind = 'device' as const;
  private handler: ((e: DeviceMotionEvent) => void) | null = null;
  start(onSample: (s: MotionSample) => void): void {
    this.stop();
    this.handler = (e) => {
      const r = e.rotationRate;
      onSample({
        // DeviceMotion timestamps share the performance clock; map to wall time like clientNow().
        t: performance.timeOrigin + (e.timeStamp || performance.now()),
        lin: v3(e.acceleration),
        acc: v3(e.accelerationIncludingGravity),
        rot: r && r.alpha !== null && r.beta !== null && r.gamma !== null ? [r.alpha, r.beta, r.gamma] : null,
      });
    };
    window.addEventListener('devicemotion', this.handler);
  }
  stop(): void {
    if (this.handler) window.removeEventListener('devicemotion', this.handler);
    this.handler = null;
  }
}

/** Synthetic sensor stream for desktop testing (`?sim=1`). Idle noise plus swings on demand. */
export class SimMotionSource implements MotionSource {
  readonly kind = 'sim' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private queue: MotionSample[] = [];
  private seed = 1;
  start(onSample: (s: MotionSample) => void): void {
    this.stop();
    const step = 1000 / 60;
    let last = performance.timeOrigin + performance.now();
    this.timer = setInterval(() => {
      const now = performance.timeOrigin + performance.now();
      while (last + step <= now) {
        last += step;
        const q = this.queue[0];
        if (q && q.t <= last) {
          this.queue.shift();
          onSample({ ...q, t: last });
        } else {
          const n = () => (Math.random() - 0.5) * 0.08;
          onSample({ t: last, lin: [n(), n(), n()], acc: [0.4 + n(), 9.6 + n(), 1.9 + n()], rot: [n(), n(), n()] });
        }
      }
    }, 8);
  }
  /** Queues a synthetic gesture starting now. */
  swing(kind: FixtureKind = 'medium'): void {
    const t0 = performance.timeOrigin + performance.now();
    const samples = generateFixture(kind, { seed: this.seed++, t0, lengthMs: 1600, rateHz: 60 });
    this.queue = samples.map((s) => ({ ...s }));
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export function isSim(): boolean {
  return new URLSearchParams(location.search).get('sim') === '1';
}

export function vibrate(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not supported (iOS) */
  }
}

/** Keeps the screen awake during a game (Screen Wake Lock API, where available). */
export class WakeLock {
  private lock: { release(): Promise<void> } | null = null;
  async acquire(): Promise<void> {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
      if (wl && !this.lock) this.lock = await wl.request('screen');
    } catch {
      this.lock = null;
    }
  }
  release(): void {
    void this.lock?.release().catch(() => undefined);
    this.lock = null;
  }
}
