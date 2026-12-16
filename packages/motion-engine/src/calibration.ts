import { clamp, mag } from './filters.js';
import type { DeviceProfile, GestureFeatures, MotionSample, Vec3 } from './types.js';
import { SENSITIVITY_MAX, SENSITIVITY_MIN } from './types.js';

/**
 * Two-step calibration:
 *  1. Stationary baseline: the phone must be held still (low variance) for `stillMs`.
 *     Produces gravity estimate, noise floor and sampling rate.
 *  2. One comfortable practice gesture: produces a *bounded* sensitivity factor and the
 *     player's gesture shape (used only by the consistency component).
 *
 * The sensitivity factor is limited to [0.94, 1.06] and is derived with a 1/4 power,
 * so a deliberately weak practice swing can increase later acceleration scores by at most 6 %.
 * All scoring uses shared absolute references; calibration never redefines what a "strong" swing is.
 */
export const REFERENCE_PRACTICE_PEAK = 26; // m/s^2

export interface StillnessResult {
  ok: boolean;
  progress: number; // 0..1
  noiseFloor: number;
  gravity: Vec3 | null;
  sampleRateHz: number;
}

export class StillnessCalibrator {
  private window: MotionSample[] = [];
  constructor(private readonly stillMs = 1200, private readonly maxStd = 0.45) {}

  reset(): void {
    this.window = [];
  }

  push(s: MotionSample): StillnessResult {
    this.window.push(s);
    const last = s.t;
    while (this.window.length && this.window[0]!.t < last - this.stillMs) this.window.shift();
    const span = this.window.length > 1 ? last - this.window[0]!.t : 0;
    const mags: number[] = [];
    let gx = 0, gy = 0, gz = 0, gn = 0;
    for (const w of this.window) {
      if (w.lin) mags.push(mag(w.lin));
      else if (w.acc) mags.push(Math.abs(mag(w.acc) - 9.81));
      if (w.acc) {
        gx += w.acc[0];
        gy += w.acc[1];
        gz += w.acc[2];
        gn++;
      }
    }
    const mean = mags.reduce((a, b) => a + b, 0) / Math.max(1, mags.length);
    const sd = Math.sqrt(mags.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, mags.length));
    const still = sd < this.maxStd && mean < 1.2;
    if (!still) {
      // Restart the window from the most recent sample: stillness must be continuous.
      this.window = [s];
    }
    const progress = still ? clamp(span / this.stillMs, 0, 1) : 0;
    const dts: number[] = [];
    for (let i = 1; i < this.window.length; i++) dts.push(this.window[i]!.t - this.window[i - 1]!.t);
    dts.sort((a, b) => a - b);
    const med = dts.length ? dts[Math.floor(dts.length / 2)]! : 16.7;
    return {
      ok: still && span >= this.stillMs * 0.98,
      progress,
      noiseFloor: Math.round(Math.max(mean, sd) * 1000) / 1000,
      gravity: gn ? [gx / gn, gy / gn, gz / gn] : null,
      sampleRateHz: Math.round(1000 / Math.max(1, med)),
    };
  }
}

export function sensitivityFromPractice(practicePeak: number): number {
  if (!(practicePeak > 0)) return 1;
  return clamp(Math.pow(REFERENCE_PRACTICE_PEAK / practicePeak, 0.25), SENSITIVITY_MIN, SENSITIVITY_MAX);
}

export function buildProfile(
  still: StillnessResult,
  practice: GestureFeatures | null,
  caps: { hasLinear: boolean; hasGravity: boolean; hasRotation: boolean },
): DeviceProfile {
  return {
    noiseFloor: still.noiseFloor,
    gravity: still.gravity,
    sampleRateHz: still.sampleRateHz,
    sensitivity: practice ? sensitivityFromPractice(practice.peakAcc) : 1,
    ...caps,
    practice: practice
      ? { durationMs: practice.durationMs, timeToPeakMs: practice.timeToPeakMs, decelRatio: practice.decelRatio }
      : null,
  };
}
