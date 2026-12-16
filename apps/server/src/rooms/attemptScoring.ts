import { analyzeTrace, fromTuple, generateFixture, randomSwing, type GestureFeatures, type MotionSample } from '@sma/motion-engine';
import { scoreGesture, scoreTouch, touchFeatures, type ScoreResult, type ShapeProfile } from '@sma/scoring-engine';
import { TURN_TIMING, type RejectReason, type SubmitMotionPayload, type SubmitTouchPayload } from '@sma/shared';

/**
 * Server-side authoritative scoring. The client submits its sample window; the server
 * re-runs the deterministic analysis and computes the score itself. Client-side scores
 * are never trusted. Raw samples are discarded after this function returns.
 */
export interface ScoredAttempt {
  ok: true;
  result: ScoreResult;
  features: GestureFeatures | null;
  shape: ShapeProfile;
  reactionMs: number;
  peakOffsetMs: number;
}
export interface RejectedAttempt {
  ok: false;
  reason: RejectReason;
}

export interface PlayerScoringContext {
  sensitivity: number;
  practice: ShapeProfile | null;
  recent: ShapeProfile[];
}

export function refsFor(ctx: PlayerScoringContext): ShapeProfile[] {
  return [...(ctx.practice ? [ctx.practice] : []), ...ctx.recent.slice(-2)];
}

export function scoreMotionSubmission(
  p: SubmitMotionPayload,
  turn: { goAt: number; deadline: number },
  ctx: PlayerScoringContext,
): ScoredAttempt | RejectedAttempt {
  const samples: MotionSample[] = p.samples.map((t) => fromTuple(t));
  // Server GO time expressed on the client's clock, with a tolerance for clock-sync error.
  const notBefore = turn.goAt - p.clockOffsetMs - TURN_TIMING.falseStartToleranceMs;
  const analysis = analyzeTrace(samples, { notBefore });
  if (!analysis.valid || !analysis.features) return { ok: false, reason: analysis.reason ?? 'insufficient_data' };
  const f = analysis.features;
  const startServer = f.startT + p.clockOffsetMs;
  const reactionMs = Math.max(0, startServer - turn.goAt);
  const windowMs = turn.deadline - turn.goAt;
  const result = scoreGesture(f, { reactionMs, windowMs, sensitivity: ctx.sensitivity, refs: refsFor(ctx) });
  return {
    ok: true,
    result,
    features: f,
    shape: { durationMs: f.durationMs, timeToPeakMs: f.timeToPeakMs, decelRatio: f.decelRatio },
    reactionMs,
    peakOffsetMs: f.peakT + p.clockOffsetMs - turn.goAt,
  };
}

export function scoreTouchSubmission(
  p: SubmitTouchPayload,
  turn: { goAt: number; deadline: number },
  ctx: PlayerScoringContext,
): ScoredAttempt | RejectedAttempt {
  const f = touchFeatures(p.points, p.viewport);
  if (!f) return { ok: false, reason: 'insufficient_data' };
  const startServer = f.startT + p.clockOffsetMs;
  if (startServer < turn.goAt - TURN_TIMING.falseStartToleranceMs) return { ok: false, reason: 'false_start' };
  const reactionMs = Math.max(0, startServer - turn.goAt);
  const result = scoreTouch(f, { reactionMs, windowMs: turn.deadline - turn.goAt, refs: ctx.recent });
  if (!result) return { ok: false, reason: 'too_weak' };
  return {
    ok: true,
    result,
    features: null,
    shape: { durationMs: f.durationMs, timeToPeakMs: f.durationMs / 2, decelRatio: 1 - f.endRatio },
    reactionMs,
    peakOffsetMs: reactionMs + f.durationMs / 2,
  };
}

/**
 * Simulated players (demo mode / tests). They produce a synthetic motion trace that goes
 * through exactly the same analysis + scoring path as a real phone.
 */
export function botSubmission(rand: () => number, skill: number, goAt: number): { payload: SubmitMotionPayload; delayMs: number } {
  const reaction = 250 + rand() * (700 + (1 - skill) * 1800);
  const swing = randomSwing(rand, skill);
  // The trace starts 700 ms before the swing onset; align onset with GO + reaction.
  const onset = goAt + reaction;
  const samples = generateFixture('medium', { seed: Math.floor(rand() * 1e9), swing, t0: onset - swing.onsetMs, rateHz: 60, lengthMs: 1800 });
  const tuples = samples.map((s) => [
    s.t,
    s.lin?.[0] ?? null,
    s.lin?.[1] ?? null,
    s.lin?.[2] ?? null,
    s.acc?.[0] ?? null,
    s.acc?.[1] ?? null,
    s.acc?.[2] ?? null,
    s.rot?.[0] ?? null,
    s.rot?.[1] ?? null,
    s.rot?.[2] ?? null,
  ]) as SubmitMotionPayload['samples'];
  return {
    payload: { attemptId: '', clockOffsetMs: 0, clientGoAt: goAt, samples: tuples },
    delayMs: reaction + 1000,
  };
}
