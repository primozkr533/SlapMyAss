import { afterEach, describe, expect, it } from 'vitest';
import { MotionDetector, StillnessCalibrator, buildProfile, generateFixture, sensitivityFromPractice, SENSITIVITY_MAX, SENSITIVITY_MIN, type MotionState } from '../src/index.js';

let det: MotionDetector | null = null;
afterEach(() => det?.dispose());

function feed(d: MotionDetector, kind: Parameters<typeof generateFixture>[0], opts: Parameters<typeof generateFixture>[1] = {}) {
  for (const s of generateFixture(kind, { lengthMs: 2600, ...opts })) d.push(s);
}

describe('MotionDetector state machine', () => {
  it('ARMED -> MOVEMENT_DETECTED -> ANALYZING -> VALID_ATTEMPT for a controlled swing, with an early impact event', () => {
    det = new MotionDetector();
    const states: MotionState[] = [];
    det.on('state', (s) => states.push(s));
    let impactT = 0;
    let gestureCount = 0;
    det.on('impact', (p) => (impactT = p.t));
    det.on('gesture', (p) => {
      gestureCount++;
      expect(p.attemptId).toBe('a1');
      expect(p.result.valid).toBe(true);
    });
    det.arm('a1', 0, 1e9);
    feed(det, 'medium', { t0: 1000 });
    expect(states).toContain('MOVEMENT_DETECTED');
    expect(states).toContain('ANALYZING');
    expect(states).toContain('VALID_ATTEMPT');
    expect(gestureCount).toBe(1);
    // Impact is reported shortly after the peak (onset 700 ms + ~60 ms to peak).
    expect(impactT).toBeGreaterThan(1700);
    expect(impactT).toBeLessThan(1900);
  });

  it('does not produce attempts while not armed (waiting for turn)', () => {
    det = new MotionDetector();
    det.setState('WAITING_FOR_TURN');
    let n = 0;
    det.on('gesture', () => n++);
    det.on('impact', () => n++);
    feed(det, 'strong');
    expect(n).toBe(0);
  });

  it('rejects movement before GO as a false start and re-arms', () => {
    det = new MotionDetector();
    const reasons: string[] = [];
    det.on('rejected', (p) => reasons.push(p.reason));
    det.arm('a1', 5000, 1e9);
    feed(det, 'medium', { t0: 1000 });
    expect(reasons).toContain('false_start');
    expect(det.state).toBe('ARMED');
  });

  it('continuous shaking never yields a valid attempt', () => {
    det = new MotionDetector();
    let valid = 0;
    det.on('gesture', () => valid++);
    det.arm('a1', 0, 1e9);
    feed(det, 'shaking', { lengthMs: 4000 });
    expect(valid).toBe(0);
  });

  it('ordinary handling and walking never trigger', () => {
    for (const k of ['handling', 'walking', 'stationary'] as const) {
      const d = new MotionDetector();
      let n = 0;
      d.on('gesture', () => n++);
      d.arm('x', 0, 1e9);
      feed(d, k, { lengthMs: 5000 });
      expect(n, k).toBe(0);
      d.dispose();
    }
  });

  it('ignores gestures after the attempt deadline', () => {
    det = new MotionDetector();
    let n = 0;
    det.on('gesture', () => n++);
    det.arm('a1', 0, 1200);
    feed(det, 'medium', { t0: 1000 });
    expect(n).toBe(0);
  });

  it('only one attempt per arm: after a valid gesture the detector stops listening', () => {
    det = new MotionDetector();
    let n = 0;
    det.on('gesture', () => n++);
    det.arm('a1', 0, 1e9);
    feed(det, 'medium', { t0: 1000 });
    feed(det, 'medium', { t0: 5000 });
    expect(n).toBe(1);
  });

  it('practice gestures carry no attempt id', () => {
    det = new MotionDetector();
    let id: string | null = 'x';
    det.on('gesture', (p) => (id = p.attemptId));
    det.armPractice();
    feed(det, 'medium');
    expect(id).toBeNull();
  });
});

describe('calibration', () => {
  it('detects a stable baseline from a stationary phone', () => {
    const c = new StillnessCalibrator(1000);
    let last;
    for (const s of generateFixture('stationary', { lengthMs: 1500, rateHz: 60 })) last = c.push(s);
    expect(last!.ok).toBe(true);
    expect(last!.gravity).not.toBeNull();
    expect(last!.sampleRateHz).toBeGreaterThan(50);
    expect(last!.sampleRateHz).toBeLessThan(70);
  });

  it('does not complete while the phone is moving', () => {
    const c = new StillnessCalibrator(1000);
    let last;
    for (const s of generateFixture('handling', { lengthMs: 3000 })) last = c.push(s);
    expect(last!.ok).toBe(false);
  });

  it('a deliberately weak practice swing gives at most a +6 % sensitivity boost', () => {
    expect(sensitivityFromPractice(3)).toBe(SENSITIVITY_MAX);
    expect(sensitivityFromPractice(9)).toBeLessThanOrEqual(SENSITIVITY_MAX);
    expect(sensitivityFromPractice(500)).toBe(SENSITIVITY_MIN);
    expect(sensitivityFromPractice(26)).toBeCloseTo(1, 5);
  });

  it('builds a device profile', () => {
    const c = new StillnessCalibrator(1000);
    let last;
    for (const s of generateFixture('stationary', { lengthMs: 1500 })) last = c.push(s);
    const p = buildProfile(last!, null, { hasLinear: true, hasGravity: true, hasRotation: true });
    expect(p.sensitivity).toBe(1);
    expect(p.practice).toBeNull();
  });
});
