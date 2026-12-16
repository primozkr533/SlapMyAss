import { categoryFor, type ScoreComponents } from '@sma/shared';
import { combine, timingQuality, type ScoreResult } from './score.js';

/**
 * Touch fallback controller scoring (for devices without usable motion sensors).
 * A controlled swipe: the player swipes across the "target pad" and stops before lifting.
 * Mapped onto the same five components and the same combine() curve, so scores are comparable
 * in range but they are flagged as touch scores everywhere in the UI.
 */
export interface TouchFeatures {
  distance: number; // in viewport heights
  durationMs: number;
  peakVelocity: number; // viewport heights / s
  straightness: number; // displacement / path length (0..1)
  endRatio: number; // velocity over the last 25 % of the swipe / peak velocity
  startT: number;
}

export function touchFeatures(points: readonly (readonly [number, number, number])[], viewport: readonly [number, number]): TouchFeatures | null {
  if (points.length < 3) return null;
  const h = viewport[1];
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  let path = 0;
  const vel: { t: number; v: number }[] = [];
  for (let i = 1; i < pts.length; i++) {
    const [t0, x0, y0] = pts[i - 1]!;
    const [t1, x1, y1] = pts[i]!;
    const d = Math.hypot(x1 - x0, y1 - y0) / h;
    path += d;
    const dt = Math.max(1, t1 - t0) / 1000;
    vel.push({ t: t1, v: d / dt });
  }
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const disp = Math.hypot(last[1] - first[1], last[2] - first[2]) / h;
  // Smooth velocity with a 3-tap filter.
  const vs = vel.map((p, i) => {
    const a = vel[i - 1]?.v ?? p.v;
    const c = vel[i + 1]?.v ?? p.v;
    return (a + 2 * p.v + c) / 4;
  });
  const peak = Math.max(...vs);
  const tail = vs.slice(Math.floor(vs.length * 0.75));
  const endV = tail.reduce((a, b) => a + b, 0) / Math.max(1, tail.length);
  return {
    distance: disp,
    durationMs: last[0] - first[0],
    peakVelocity: peak,
    straightness: path > 0 ? Math.min(1, disp / path) : 0,
    endRatio: peak > 0 ? endV / peak : 1,
    startT: first[0],
  };
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function scoreTouch(f: TouchFeatures, ctx: { reactionMs: number; windowMs: number; refs: { durationMs: number }[] }): ScoreResult | null {
  if (f.distance < 0.18 || f.durationMs < 40) return null;
  const v = f.peakVelocity;
  let speed: number;
  if (v < 1) speed = 0;
  else if (v < 3.5) speed = 1 - Math.pow((3.5 - v) / 2.5, 1.5);
  else if (v <= 5.5) speed = 1;
  else speed = Math.max(0.3, 1 - 0.7 * Math.pow((v - 5.5) / 8, 0.9));
  const timing = timingQuality(ctx.reactionMs, f.durationMs + 100, ctx.windowMs);
  const smoothness = clamp01((f.straightness - 0.75) / 0.2);
  const deceleration = f.endRatio <= 0.45 ? 1 : clamp01(1 - (f.endRatio - 0.45) / 0.5);
  let consistency = 0.75;
  if (ctx.refs.length) {
    const ref = ctx.refs.reduce((a, r) => a + r.durationMs, 0) / ctx.refs.length;
    consistency = clamp01(1 - (1.1 * Math.abs(f.durationMs - ref)) / Math.max(120, ref));
  }
  const components: ScoreComponents = { acceleration: speed, timing, smoothness, deceleration, consistency };
  const { score, quality } = combine(components);
  return { score, quality, components, category: categoryFor(score).id };
}
