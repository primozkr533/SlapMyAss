import type { Socket } from 'socket.io-client';
import {
  MotionDetector,
  StillnessCalibrator,
  buildProfile,
  capSamples,
  toTuple,
  type DeviceProfile,
  type FixtureKind,
  type GestureFeatures,
  type MotionSample,
  type MotionState,
  type RejectReason,
  type StillnessResult,
} from '@sma/motion-engine';
import { emitAck } from '../lib/socket';
import { clientNow, type ClockSync } from '../lib/clock';
import { DeviceMotionSource, SimMotionSource, vibrate, type MotionSource } from './motion';

export type CalibStage = 'idle' | 'still' | 'practice' | 'done';

export interface ControllerView {
  motion: MotionState;
  calib: CalibStage;
  stillProgress: number;
  practiceFeedback: RejectReason | null;
  lastReject: string | null;
  submitting: boolean;
  liveMag: number;
  profile: DeviceProfile | null;
  sensorLost: boolean;
}

/**
 * Phone-side controller: sensor stream -> detector -> server.
 * The detector only reports; all scoring happens on the server from the submitted samples.
 */
export class Controller {
  readonly detector = new MotionDetector();
  private still = new StillnessCalibrator();
  private stillResult: StillnessResult | null = null;
  private source: MotionSource | null = null;
  private listeners = new Set<() => void>();
  private armedFor: string | null = null;
  private clientGoAt = 0;
  view: ControllerView = {
    motion: 'DISABLED',
    calib: 'idle',
    stillProgress: 0,
    practiceFeedback: null,
    lastReject: null,
    submitting: false,
    liveMag: 0,
    profile: null,
    sensorLost: false,
  };

  constructor(
    private socket: Socket,
    private clock: ClockSync,
  ) {
    this.detector.on('state', (s) => this.patch({ motion: s, sensorLost: s === 'DISCONNECTED' }));
    this.detector.on('sample', (p) => {
      // Throttle UI updates of the live meter.
      if (Math.abs(p.linMag - this.view.liveMag) > 0.4) this.patch({ liveMag: p.linMag });
    });
    this.detector.on('impact', (p) => this.onImpact(p.attemptId, p.peakAcc, p.t));
    this.detector.on('gesture', (p) => void this.onGesture(p.attemptId, p.result.features!, p.window));
    this.detector.on('rejected', (p) => {
      if (p.attemptId === null) this.patch({ practiceFeedback: p.reason });
      else {
        this.patch({ lastReject: p.reason });
        vibrate([30, 40, 30]);
      }
    });
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private patch(p: Partial<ControllerView>) {
    this.view = { ...this.view, ...p };
    this.listeners.forEach((f) => f());
  }

  get sim(): SimMotionSource | null {
    return this.source instanceof SimMotionSource ? this.source : null;
  }

  startSensors(kind: 'device' | 'sim'): void {
    this.source?.stop();
    this.source = kind === 'sim' ? new SimMotionSource() : new DeviceMotionSource();
    this.source.start((s) => this.onSample(s));
    this.detector.setState('CALIBRATING');
  }

  /** Restarts sensors after a page refresh, keeping the calibration already stored on the server. */
  resumeSensors(kind: 'device' | 'sim'): void {
    this.source?.stop();
    this.source = kind === 'sim' ? new SimMotionSource() : new DeviceMotionSource();
    this.source.start((s) => this.onSample(s));
    this.patch({ calib: 'done' });
    this.detector.setState('WAITING_FOR_TURN');
  }

  stopSensors(): void {
    this.source?.stop();
    this.source = null;
  }

  private onSample(s: MotionSample) {
    if (this.view.calib === 'still') {
      const r = this.still.push(s);
      this.stillResult = r;
      if (Math.abs(r.progress - this.view.stillProgress) > 0.04 || r.ok) this.patch({ stillProgress: r.progress });
      if (r.ok) {
        this.patch({ calib: 'practice', practiceFeedback: null });
        this.detector.armPractice();
        vibrate(40);
      }
    }
    this.detector.push(s);
  }

  beginCalibration(): void {
    this.still.reset();
    this.stillResult = null;
    this.patch({ calib: 'still', stillProgress: 0, practiceFeedback: null, profile: null });
    this.detector.setState('CALIBRATING');
  }

  /** Practice gesture validated locally: build the device profile and report it to the server. */
  private async finishPractice(f: GestureFeatures) {
    const still = this.stillResult ?? { ok: true, progress: 1, noiseFloor: 0.1, gravity: null, sampleRateHz: 60 };
    const profile = buildProfile(still, f, { hasLinear: true, hasGravity: !!still.gravity, hasRotation: true });
    this.patch({ calib: 'done', profile });
    this.detector.disarm('WAITING_FOR_TURN');
    vibrate([40, 60, 40]);
    await emitAck(this.socket, 'player:controller', {
      controller: this.source?.kind === 'sim' ? 'sim' : 'motion',
      calibrated: true,
      sensitivity: profile.sensitivity,
      practice: profile.practice ?? undefined,
    });
  }

  skipCalibrationForTouch(): void {
    this.stopSensors();
    this.patch({ calib: 'done' });
    void emitAck(this.socket, 'player:controller', { controller: 'touch', calibrated: false });
  }

  /** Arms for the server attempt (idempotent per attempt id). Times are server ms. */
  arm(attemptId: string, goAtServer: number, deadlineServer: number): void {
    if (this.armedFor === attemptId && (this.detector.state === 'ARMED' || this.detector.state === 'MOVEMENT_DETECTED' || this.detector.state === 'ANALYZING')) return;
    this.armedFor = attemptId;
    this.clientGoAt = goAtServer - this.clock.offset;
    this.patch({ lastReject: null, submitting: false });
    this.detector.arm(attemptId, this.clientGoAt, deadlineServer - this.clock.offset);
  }

  /** Server asked for a retry within the same window. */
  rearm(attemptId: string, goAtServer: number, deadlineServer: number): void {
    this.armedFor = null;
    this.arm(attemptId, goAtServer, deadlineServer);
  }

  disarm(): void {
    this.armedFor = null;
    if (this.detector.state !== 'DISABLED' && this.detector.state !== 'CALIBRATING') this.detector.disarm('WAITING_FOR_TURN');
  }

  resultShown(): void {
    this.detector.showResult(clientNow());
  }

  private onImpact(attemptId: string | null, peakAcc: number, t: number) {
    if (attemptId === null) return;
    // Do not animate false starts on the TV.
    if (t < this.clientGoAt - 120) return;
    vibrate(60);
    void emitAck(this.socket, 'turn:impact', {
      attemptId,
      peakAcc: Math.min(400, peakAcc),
      peakAt: t + this.clock.offset,
      detectionMs: Math.max(0, clientNow() - t),
    });
  }

  private async onGesture(attemptId: string | null, f: GestureFeatures, window: MotionSample[]) {
    if (attemptId === null) {
      await this.finishPractice(f);
      return;
    }
    this.patch({ submitting: true });
    const samples = capSamples(window, 560).map(toTuple);
    const r = await emitAck(this.socket, 'turn:submit', { attemptId, clockOffsetMs: this.clock.offset, clientGoAt: this.clientGoAt, samples }, 6000);
    this.patch({ submitting: false });
    if (!r.ok) this.patch({ lastReject: r.error });
  }

  /** Touch fallback submission. Points are [clientMs, x, y]. */
  async submitTouch(attemptId: string, points: [number, number, number][], viewport: [number, number]): Promise<void> {
    if (points.length < 3) return;
    const t0 = points[0]![0];
    const tEnd = points.at(-1)![0];
    const dist = points.reduce((a, p, i) => (i ? a + Math.hypot(p[1] - points[i - 1]![1], p[2] - points[i - 1]![2]) : 0), 0);
    const speed = dist / Math.max(1, tEnd - t0); // px/ms
    void emitAck(this.socket, 'turn:impact', { attemptId, peakAcc: Math.min(60, speed * 12), peakAt: (t0 + tEnd) / 2 + this.clock.offset });
    this.patch({ submitting: true });
    const r = await emitAck(this.socket, 'turn:submitTouch', { attemptId, clockOffsetMs: this.clock.offset, clientGoAt: this.clientGoAt, points: points.slice(0, 400), viewport }, 6000);
    this.patch({ submitting: false });
    if (!r.ok) this.patch({ lastReject: r.error });
  }

  setGoForTouch(goAtServer: number): void {
    this.clientGoAt = goAtServer - this.clock.offset;
  }

  simSwing(kind: FixtureKind): void {
    this.sim?.swing(kind);
  }

  /** Called from the detector 'gesture' path during practice. */
  dispose(): void {
    this.stopSensors();
    this.detector.dispose();
  }
}
