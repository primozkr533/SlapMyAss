import type { GestureFeatures } from '@sma/motion-engine';
import { SENSITIVITY_MAX, SENSITIVITY_MIN } from '@sma/motion-engine';
import { categoryFor, type ScoreCategoryId, type ScoreComponents } from '@sma/shared';

/**
 * SLAP MY ASS arcade scoring model (v1).
 *
 * The score is an entertainment value from 000 to 999. It is NOT a measurement of force,
 * impact energy or hand speed. It is deterministic: identical features + context always
 * produce the identical score. No randomness is involved.
 *
 *   Q = 0.30 * acceleration + 0.25 * timing + 0.20 * smoothness + 0.15 * deceleration + 0.10 * consistency
 *   score = round(999 * Q ^ GAMMA)
 *
 * Each component is a bounded nonlinear response curve in [0, 1]. The acceleration curve
 * has a "sweet spot" plateau and *declines* above it, so a hard, uncontrolled swing scores
 * lower than a well-timed, smooth, controlled one (diminishing returns + saturation limits).
 */
export const WEIGHTS = { acceleration: 0.3, timing: 0.25, smoothness: 0.2, deceleration: 0.15, consistency: 0.1 } as const;
export const GAMMA = 2;
export const SCORING_VERSION = 1;

export const ACCEL = {
  min: 9, // below: no score (the motion engine rejects these anyway)
  sweetLow: 30,
  sweetHigh: 40,
  riseExp: 1.5,
  declineSpan: 60,
  declineDepth: 0.7,
  declineExp: 0.9,
  floor: 0.3,
  saturatedCap: 0.6,
} as const;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function accelerationQuality(peakAcc: number, sensitivity = 1, saturated = false): number {
  const s = Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, sensitivity));
  const a = peakAcc * s;
  let q: number;
  if (a < ACCEL.min) q = 0;
  else if (a < ACCEL.sweetLow) q = 1 - Math.pow((ACCEL.sweetLow - a) / (ACCEL.sweetLow - ACCEL.min), ACCEL.riseExp);
  else if (a <= ACCEL.sweetHigh) q = 1;
  else q = Math.max(ACCEL.floor, 1 - ACCEL.declineDepth * Math.pow((a - ACCEL.sweetHigh) / ACCEL.declineSpan, ACCEL.declineExp));
  if (saturated) q = Math.min(q, ACCEL.saturatedCap);
  return clamp01(q);
}

/**
 * Timing = reaction after GO (55 %) + gesture duration (45 %).
 * Reaction: 150..1200 ms is ideal; very fast anticipations and late swings lose points.
 */
export function timingQuality(reactionMs: number, durationMs: number, windowMs: number): number {
  const r = Math.max(0, reactionMs);
  let reaction: number;
  if (r < 150) reaction = 0.85 + (0.15 * r) / 150;
  else if (r <= 1200) reaction = 1;
  else reaction = Math.max(0.3, 1 - (0.7 * (r - 1200)) / Math.max(1, windowMs - 1200));
  let dur: number;
  if (durationMs >= 260 && durationMs <= 360) dur = 1;
  else if (durationMs < 260) dur = Math.max(0.4, 1 - (260 - durationMs) / 280);
  else dur = Math.max(0.35, 1 - (durationMs - 360) / 650);
  return clamp01(0.55 * reaction + 0.45 * dur);
}

export function smoothnessQuality(f: GestureFeatures): number {
  const crossings = Math.max(0, f.zeroCrossings - 2) * 0.18;
  const peaks = Math.max(0, f.extraPeaks - 1) * 0.15;
  const tv = Math.max(0, f.tvRatio - 1) * 0.6;
  const off = Math.max(0, f.offAxis - 0.45) * 0.8;
  const rough = Math.max(0, f.roughness - 0.03) * 5;
  return clamp01(1 - crossings - peaks - tv - off - rough);
}

export function decelerationQuality(f: GestureFeatures): number {
  const ratio = f.decelRatio >= 0.85 ? 1 : Math.pow(f.decelRatio / 0.85, 1.3);
  const sharp = f.decelSharpness >= 0.6 ? 1 : f.decelSharpness / 0.6;
  const settle = f.settleRatio <= 0.03 ? 1 : clamp01(1 - (f.settleRatio - 0.03) / 0.22);
  return clamp01(0.55 * ratio + 0.15 * sharp + 0.3 * settle);
}

export interface ShapeProfile {
  durationMs: number;
  timeToPeakMs: number;
  decelRatio: number;
}

/** Consistency with the player's own practice gesture and recent attempts (shape only, never magnitude). */
export function consistencyQuality(f: GestureFeatures, refs: ShapeProfile[]): number {
  if (!refs.length) return 0.75;
  const n = refs.length;
  const ref = refs.reduce(
    (acc, r) => ({ durationMs: acc.durationMs + r.durationMs / n, timeToPeakMs: acc.timeToPeakMs + r.timeToPeakMs / n, decelRatio: acc.decelRatio + r.decelRatio / n }),
    { durationMs: 0, timeToPeakMs: 0, decelRatio: 0 },
  );
  const dDur = Math.abs(f.durationMs - ref.durationMs) / Math.max(120, ref.durationMs);
  const shapeA = f.timeToPeakMs / Math.max(1, f.durationMs);
  const shapeB = ref.timeToPeakMs / Math.max(1, ref.durationMs);
  const dShape = Math.abs(shapeA - shapeB);
  const dDecel = Math.abs(f.decelRatio - ref.decelRatio);
  return clamp01(1 - 1.1 * dDur - 1.2 * dShape - 0.8 * dDecel);
}

export interface ScoreContext {
  reactionMs: number;
  windowMs: number;
  sensitivity: number;
  refs: ShapeProfile[];
}

export interface ScoreResult {
  score: number;
  category: ScoreCategoryId;
  components: ScoreComponents;
  quality: number;
}

export function combine(c: ScoreComponents): { score: number; quality: number } {
  const q =
    WEIGHTS.acceleration * clamp01(c.acceleration) +
    WEIGHTS.timing * clamp01(c.timing) +
    WEIGHTS.smoothness * clamp01(c.smoothness) +
    WEIGHTS.deceleration * clamp01(c.deceleration) +
    WEIGHTS.consistency * clamp01(c.consistency);
  const quality = clamp01(q);
  const score = Math.max(0, Math.min(999, Math.round(999 * Math.pow(quality, GAMMA))));
  return { score, quality };
}

export function scoreGesture(f: GestureFeatures, ctx: ScoreContext): ScoreResult {
  const components: ScoreComponents = {
    acceleration: round4(accelerationQuality(f.peakAcc, ctx.sensitivity, f.saturated)),
    timing: round4(timingQuality(ctx.reactionMs, f.durationMs, ctx.windowMs)),
    smoothness: round4(smoothnessQuality(f)),
    deceleration: round4(decelerationQuality(f)),
    consistency: round4(consistencyQuality(f, ctx.refs)),
  };
  const { score, quality } = combine(components);
  return { score, quality, components, category: categoryFor(score).id };
}

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}
