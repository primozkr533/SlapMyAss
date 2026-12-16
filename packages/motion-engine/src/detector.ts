import { analyzeTrace, ANALYSIS } from './analyze.js';
import { LowPass1, LowPass3, mag } from './filters.js';
// Timer functions exist in browsers and Node; declared locally so the package needs no DOM/Node lib.
declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(id: unknown): void;

import type { AnalysisResult, DeviceProfile, MotionSample, RejectReason, Vec3 } from './types.js';

/**
 * Live motion detection state machine (runs on the phone).
 *
 *   DISABLED -> PERMISSION_REQUIRED -> CALIBRATING -> READY -> WAITING_FOR_TURN
 *   WAITING_FOR_TURN -> ARMED (server issued attempt + GO)
 *   ARMED -> MOVEMENT_DETECTED -> ANALYZING -> VALID_ATTEMPT | INVALID_ATTEMPT
 *   VALID_ATTEMPT -> RESULT (server score) -> COOLDOWN -> WAITING_FOR_TURN
 *   INVALID_ATTEMPT -> ARMED (retry within the window) | WAITING_FOR_TURN
 *   any -> DISCONNECTED (sensor stream stalls) -> previous state when samples resume
 */
export type MotionState =
  | 'DISABLED'
  | 'PERMISSION_REQUIRED'
  | 'CALIBRATING'
  | 'READY'
  | 'WAITING_FOR_TURN'
  | 'ARMED'
  | 'MOVEMENT_DETECTED'
  | 'ANALYZING'
  | 'VALID_ATTEMPT'
  | 'INVALID_ATTEMPT'
  | 'RESULT'
  | 'COOLDOWN'
  | 'DISCONNECTED';

export interface DetectorEvents {
  state: (s: MotionState, prev: MotionState) => void;
  /** Fired as soon as the acceleration peak has passed (low-latency "impact"). */
  impact: (p: { attemptId: string | null; peakAcc: number; t: number }) => void;
  gesture: (p: { attemptId: string | null; result: AnalysisResult; window: MotionSample[] }) => void;
  rejected: (p: { attemptId: string | null; reason: RejectReason; features: AnalysisResult['features'] }) => void;
  sample: (p: { t: number; linMag: number; rotMag: number; gravity: Vec3 | null }) => void;
}

type Handlers = { [K in keyof DetectorEvents]: Set<DetectorEvents[K]> };

export interface DetectorConfig {
  triggerAcc: number; // m/s^2 smoothed magnitude that opens a gesture
  quietAcc: number; // m/s^2 below which the gesture is considered finished
  quietMs: number;
  settleMs: number;
  bufferMs: number;
  stallMs: number;
  cooldownMs: number;
}

export const DEFAULT_DETECTOR_CONFIG: DetectorConfig = {
  triggerAcc: 6.5,
  quietAcc: 2.6,
  quietMs: 110,
  settleMs: 270,
  bufferMs: 3200,
  stallMs: 1200,
  cooldownMs: 1200,
};

export class MotionDetector {
  state: MotionState = 'DISABLED';
  private prevState: MotionState = 'DISABLED';
  private handlers: Handlers = { state: new Set(), impact: new Set(), gesture: new Set(), rejected: new Set(), sample: new Set() };
  private buf: MotionSample[] = [];
  private gravity = new LowPass3(500);
  private smooth = new LowPass1(18);
  private lastT: number | null = null;
  private gestureStartT = 0;
  private quietSince: number | null = null;
  private endT: number | null = null;
  private runningPeak = 0;
  private impactSent = false;
  private attemptId: string | null = null;
  private goAt = -Infinity;
  private deadline = Infinity;
  private practice = false;
  private stallTimer: unknown = null;
  private cooldownUntil = 0;
  readonly cfg: DetectorConfig;
  profile: DeviceProfile | null = null;

  constructor(cfg: Partial<DetectorConfig> = {}) {
    this.cfg = { ...DEFAULT_DETECTOR_CONFIG, ...cfg };
  }

  on<K extends keyof DetectorEvents>(ev: K, fn: DetectorEvents[K]): () => void {
    (this.handlers[ev] as Set<DetectorEvents[K]>).add(fn);
    return () => (this.handlers[ev] as Set<DetectorEvents[K]>).delete(fn);
  }

  private emit<K extends keyof DetectorEvents>(ev: K, ...args: Parameters<DetectorEvents[K]>): void {
    for (const fn of this.handlers[ev] as Set<(...a: Parameters<DetectorEvents[K]>) => void>) fn(...args);
  }

  setState(s: MotionState): void {
    if (s === this.state) return;
    const prev = this.state;
    if (s !== 'DISCONNECTED') this.prevState = s;
    this.state = s;
    this.emit('state', s, prev);
  }

  /** Arms detection for a server-issued attempt. Gestures starting before goAt are false starts. */
  arm(attemptId: string, goAt: number, deadline: number): void {
    this.attemptId = attemptId;
    this.goAt = goAt;
    this.deadline = deadline;
    this.practice = false;
    this.resetGesture();
    this.setState('ARMED');
  }

  /** Practice gestures during calibration: no attempt id, never reaches the leaderboard. */
  armPractice(): void {
    this.attemptId = null;
    this.goAt = -Infinity;
    this.deadline = Infinity;
    this.practice = true;
    this.resetGesture();
    this.setState('ARMED');
  }

  disarm(next: MotionState = 'WAITING_FOR_TURN'): void {
    this.attemptId = null;
    this.practice = false;
    this.resetGesture();
    this.setState(next);
  }

  /** Called after the server returns a final score. */
  showResult(now: number): void {
    this.setState('RESULT');
    this.cooldownUntil = now + this.cfg.cooldownMs;
    this.setState('COOLDOWN');
  }

  get currentAttempt(): string | null {
    return this.attemptId;
  }

  get gravityEstimate(): Vec3 | null {
    return this.gravity.value;
  }

  private resetGesture(): void {
    this.quietSince = null;
    this.endT = null;
    this.runningPeak = 0;
    this.impactSent = false;
  }

  /** Feed one normalised sample. */
  push(s: MotionSample): void {
    if (this.lastT !== null && s.t <= this.lastT) return;
    const dt = this.lastT === null ? 16 : s.t - this.lastT;
    this.lastT = s.t;
    this.buf.push(s);
    const cutoff = s.t - this.cfg.bufferMs;
    while (this.buf.length && this.buf[0]!.t < cutoff) this.buf.shift();

    // Sensor stall watchdog.
    if (this.stallTimer) clearTimeout(this.stallTimer);
    if (typeof setTimeout === 'function') {
      this.stallTimer = setTimeout(() => this.setState('DISCONNECTED'), this.cfg.stallMs);
    }
    if (this.state === 'DISCONNECTED') {
      this.state = this.prevState;
      this.emit('state', this.state, 'DISCONNECTED');
    }

    // Linear acceleration (OS provided, or acc-incl-gravity minus a frozen gravity estimate).
    let lin: Vec3 | null = s.lin;
    if (s.acc) {
      const g = this.gravity.value;
      if (!g) this.gravity.update(s.acc, dt);
      else {
        const resid = mag([s.acc[0] - g[0], s.acc[1] - g[1], s.acc[2] - g[2]]);
        if (resid < 1.2) this.gravity.update(s.acc, dt); // freeze gravity while moving
      }
      if (!lin) {
        const g2 = this.gravity.value!;
        lin = [s.acc[0] - g2[0], s.acc[1] - g2[1], s.acc[2] - g2[2]];
      }
    }
    if (!lin) return;
    const linMag = this.smooth.update(mag(lin), dt);
    const rotMag = s.rot ? mag(s.rot) : 0;
    this.emit('sample', { t: s.t, linMag, rotMag, gravity: this.gravity.value });

    if (this.state === 'COOLDOWN' && s.t >= this.cooldownUntil) this.setState('WAITING_FOR_TURN');
    if (this.state === 'ARMED') {
      if (s.t > this.deadline) return;
      if (linMag >= this.cfg.triggerAcc) {
        this.gestureStartT = s.t;
        this.runningPeak = linMag;
        this.setState('MOVEMENT_DETECTED');
      }
      return;
    }
    if (this.state === 'MOVEMENT_DETECTED') {
      if (linMag > this.runningPeak) this.runningPeak = linMag;
      // Low-latency impact: the peak is behind us once the magnitude drops below 70 % of it.
      if (!this.impactSent && this.runningPeak >= ANALYSIS.minPeak && linMag < 0.7 * this.runningPeak) {
        this.impactSent = true;
        this.emit('impact', { attemptId: this.attemptId, peakAcc: this.runningPeak, t: s.t });
      }
      if (linMag < this.cfg.quietAcc) {
        if (this.quietSince === null) this.quietSince = s.t;
        if (s.t - this.quietSince >= this.cfg.quietMs && this.endT === null) this.endT = s.t;
      } else this.quietSince = null;
      const tooLong = s.t - this.gestureStartT > ANALYSIS.maxDurationMs + 300;
      if ((this.endT !== null && s.t - this.endT >= this.cfg.settleMs) || tooLong) this.finish();
    }
  }

  private finish(): void {
    this.setState('ANALYZING');
    const window = this.buf.filter((x) => x.t >= this.gestureStartT - ANALYSIS.preWindowMs - 200);
    const notBefore = this.practice ? undefined : this.goAt;
    const result = analyzeTrace(window, { gravity: this.gravity.value, notBefore });
    if (result.valid) {
      this.setState('VALID_ATTEMPT');
      this.emit('gesture', { attemptId: this.attemptId, result, window });
    } else {
      this.setState('INVALID_ATTEMPT');
      this.emit('rejected', { attemptId: this.attemptId, reason: result.reason!, features: result.features });
      // Retry within the same window.
      this.resetGesture();
      this.setState('ARMED');
    }
  }

  /** Recent samples, e.g. for the diagnostics graph. */
  recent(ms: number): MotionSample[] {
    const last = this.lastT ?? 0;
    return this.buf.filter((s) => s.t >= last - ms);
  }

  dispose(): void {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }
}
