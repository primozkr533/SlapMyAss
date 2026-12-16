import { clamp, dot, mag } from './filters.js';
import type { AnalysisResult, GestureFeatures, MotionSample, RejectReason, Vec3 } from './types.js';

/**
 * Deterministic gesture analysis.
 *
 * The same function runs on the phone (for immediate feedback) and on the server
 * (authoritative scoring from the submitted sample window), so identical input always
 * produces identical features regardless of the device sampling rate:
 *
 *  1. derive linear acceleration (OS-provided, or acc-including-gravity minus a frozen
 *     low-pass gravity estimate)
 *  2. resample to a uniform 100 Hz grid (linear interpolation)
 *  3. 3-tap smoothing
 *  4. locate the peak, the active region and the principal axis
 *  5. measure the two-lobe (accelerate -> controlled stop) structure and residual motion
 */

export const ANALYSIS = {
  gridHz: 100,
  minPeak: 9, // m/s^2: below this nothing counts as a deliberate swing
  regionFloor: 2.4, // m/s^2 absolute floor for active region threshold
  regionRel: 0.12, // fraction of peak for active region threshold
  maxDipMs: 70, // dips below the threshold shorter than this do not end the region
  maxDurationMs: 900,
  shakeCrossings: 5,
  shakeExtraPeaks: 4,
  preWindowMs: 1500,
  handlingWindowMs: 350,
  maxGapMs: 130,
  settleWindowMs: 260,
  rotationOnlyDegS: 220,
} as const;

interface Grid {
  t: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  rot: Float64Array;
  n: number;
  dt: number;
}

function deriveLinear(samples: MotionSample[], gravityHint: Vec3 | null): { t: number[]; lin: Vec3[]; rot: number[]; gaps: number[] } | null {
  const t: number[] = [];
  const lin: Vec3[] = [];
  const rot: number[] = [];
  const gaps: number[] = [];
  // Gravity estimate: hint, else mean of the first 150 ms of acc-including-gravity.
  let g: [number, number, number] | null = gravityHint ? [gravityHint[0], gravityHint[1], gravityHint[2]] : null;
  if (!g) {
    const first = samples.filter((s) => s.acc && s.t - samples[0]!.t <= 150);
    if (first.length) {
      g = [0, 0, 0];
      for (const s of first) {
        g[0] += s.acc![0];
        g[1] += s.acc![1];
        g[2] += s.acc![2];
      }
      g[0] /= first.length;
      g[1] /= first.length;
      g[2] /= first.length;
    }
  }
  let lastT = -Infinity;
  let usable = 0;
  for (const s of samples) {
    if (!(s.t > lastT)) continue; // drop non-monotonic duplicates
    let l: Vec3 | null = null;
    if (s.lin && s.lin.every(Number.isFinite)) l = s.lin;
    else if (s.acc && g && s.acc.every(Number.isFinite)) {
      const raw: Vec3 = [s.acc[0] - g[0], s.acc[1] - g[1], s.acc[2] - g[2]];
      // Slowly track gravity only while the residual is tiny (frozen during motion).
      if (mag(raw) < 0.8) {
        g[0] += 0.05 * raw[0];
        g[1] += 0.05 * raw[1];
        g[2] += 0.05 * raw[2];
      }
      l = raw;
    }
    if (!l) continue;
    if (t.length) gaps.push(s.t - t[t.length - 1]!);
    t.push(s.t);
    lin.push(l);
    rot.push(s.rot && s.rot.every(Number.isFinite) ? mag(s.rot) : 0);
    usable++;
    lastT = s.t;
  }
  if (usable < 8 || usable < samples.length * 0.6) return null;
  return { t, lin, rot, gaps };
}

function resample(t: number[], lin: Vec3[], rot: number[], hz: number): Grid {
  const dt = 1000 / hz;
  const t0 = t[0]!;
  const t1 = t[t.length - 1]!;
  const n = Math.max(2, Math.floor((t1 - t0) / dt) + 1);
  const g: Grid = {
    t: new Float64Array(n),
    x: new Float64Array(n),
    y: new Float64Array(n),
    z: new Float64Array(n),
    rot: new Float64Array(n),
    n,
    dt,
  };
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = t0 + i * dt;
    while (j < t.length - 2 && t[j + 1]! < ti) j++;
    const ta = t[j]!;
    const tb = t[j + 1] ?? ta;
    const f = tb > ta ? clamp((ti - ta) / (tb - ta), 0, 1) : 0;
    const a = lin[j]!;
    const b = lin[j + 1] ?? a;
    g.t[i] = ti;
    g.x[i] = a[0] + (b[0] - a[0]) * f;
    g.y[i] = a[1] + (b[1] - a[1]) * f;
    g.z[i] = a[2] + (b[2] - a[2]) * f;
    const ra = rot[j]!;
    const rb = rot[j + 1] ?? ra;
    g.rot[i] = ra + (rb - ra) * f;
  }
  // 3-tap smoothing (~30 ms), applied once.
  for (const arr of [g.x, g.y, g.z]) {
    const c = Float64Array.from(arr);
    for (let i = 1; i < n - 1; i++) arr[i] = 0.25 * c[i - 1]! + 0.5 * c[i]! + 0.25 * c[i + 1]!;
  }
  return g;
}

function detectSaturation(lin: Vec3[]): boolean {
  let maxAbs = 0;
  for (const v of lin) maxAbs = Math.max(maxAbs, Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));
  if (maxAbs < 30) return false;
  for (let axis = 0; axis < 3; axis++) {
    let run = 1;
    for (let i = 1; i < lin.length; i++) {
      const a = lin[i]![axis]!;
      const b = lin[i - 1]![axis]!;
      if (Math.abs(a) > 30 && Math.abs(Math.abs(a) - maxAbs) < 0.02 * maxAbs && Math.abs(a - b) < 1e-6) {
        run++;
        if (run >= 3) return true;
      } else run = 1;
    }
  }
  return false;
}

function reject(reason: RejectReason, features: GestureFeatures | null = null): AnalysisResult {
  return { valid: false, reason, features };
}

export interface AnalyzeOptions {
  gravity?: Vec3 | null;
  /** Only consider gestures that start at or after this time (e.g. the GO signal). */
  notBefore?: number;
}

export function analyzeTrace(samples: MotionSample[], opts: AnalyzeOptions = {}): AnalysisResult {
  if (samples.length < 8) return reject('insufficient_data');
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const d = deriveLinear(sorted, opts.gravity ?? null);
  if (!d) return reject('insufficient_data');
  const g = resample(d.t, d.lin, d.rot, ANALYSIS.gridHz);
  const n = g.n;
  const m = new Float64Array(n);
  for (let i = 0; i < n; i++) m[i] = Math.hypot(g.x[i]!, g.y[i]!, g.z[i]!);

  // Peak (first occurrence of the maximum, deterministic).
  let pk = 0;
  for (let i = 1; i < n; i++) if (m[i]! > m[pk]!) pk = i;
  const peak = m[pk]!;
  let peakRotAll = 0;
  for (let i = 0; i < n; i++) peakRotAll = Math.max(peakRotAll, g.rot[i]!);
  if (peak < ANALYSIS.minPeak) return reject(peakRotAll > ANALYSIS.rotationOnlyDegS ? 'rotation_only' : 'too_weak');

  // Active region around the peak, tolerating short dips.
  const thr = Math.max(ANALYSIS.regionFloor, ANALYSIS.regionRel * peak);
  const maxDip = Math.round(ANALYSIS.maxDipMs / g.dt);
  let s = pk;
  let dip = 0;
  for (let i = pk - 1; i >= 0; i--) {
    if (m[i]! >= thr) {
      s = i;
      dip = 0;
    } else if (++dip > maxDip) break;
  }
  let e = pk;
  dip = 0;
  for (let i = pk + 1; i < n; i++) {
    if (m[i]! >= thr) {
      e = i;
      dip = 0;
    } else if (++dip > maxDip) break;
  }
  const startT = g.t[s]!;
  const endT = g.t[e]!;
  const peakT = g.t[pk]!;
  const durationMs = endT - startT + g.dt;

  // Sensor gaps inside the gesture make features unreliable.
  for (let i = 1; i < d.t.length; i++) {
    const gap = d.t[i]! - d.t[i - 1]!;
    if (gap > ANALYSIS.maxGapMs && d.t[i]! >= startT - 50 && d.t[i - 1]! <= endT + 50) return reject('sensor_gap');
  }

  // Principal axis = acceleration direction at peak.
  const u: Vec3 = [g.x[pk]! / peak, g.y[pk]! / peak, g.z[pk]! / peak];
  let pos = 0;
  let neg = 0;
  let pMax = 0;
  let pMin = 0;
  let tv = 0;
  let axialSq = 0;
  let perpSq = 0;
  let crossings = 0;
  let sign = 0;
  let oppT = peakT;
  let peakRot = 0;
  const hyst = 0.2 * peak;
  let prevP = 0;
  for (let i = s; i <= e; i++) {
    const v: Vec3 = [g.x[i]!, g.y[i]!, g.z[i]!];
    const p = dot(v, u);
    const mm = m[i]!;
    if (p > 0) pos += (p * g.dt) / 1000;
    else neg += (-p * g.dt) / 1000;
    pMax = Math.max(pMax, p);
    if (p < pMin) {
      pMin = p;
      oppT = g.t[i]!;
    }
    if (i > s) tv += Math.abs(p - prevP);
    prevP = p;
    axialSq += p * p;
    perpSq += Math.max(0, mm * mm - p * p);
    if (p > hyst && sign <= 0) {
      if (sign < 0) crossings++;
      sign = 1;
    } else if (p < -hyst && sign >= 0) {
      if (sign > 0) crossings++;
      sign = -1;
    }
    peakRot = Math.max(peakRot, g.rot[i]!);
  }
  // Extra peaks: local maxima of |a| above 35 % of the peak, excluding the main peak.
  let extraPeaks = 0;
  for (let i = Math.max(s, 1); i <= Math.min(e, n - 2); i++) {
    if (i === pk) continue;
    if (m[i]! > 0.35 * peak && m[i]! >= m[i - 1]! && m[i]! > m[i + 1]! && Math.abs(i - pk) * g.dt > 40) extraPeaks++;
  }
  const tvIdeal = 2 * (pMax + Math.abs(pMin));
  const tvRatio = tvIdeal > 0 ? Math.max(1, tv / tvIdeal) : 3;
  const offAxis = axialSq > 0 ? Math.sqrt(perpSq / axialSq) : 3;
  const decelRatio = Math.max(pos, neg) > 0 ? Math.min(pos, neg) / Math.max(pos, neg) : 0;
  // The opposite lobe (accelerate -> stop, in either order) should be strong and close to the peak.
  const sep = Math.abs(oppT - peakT);
  const decelSharpness =
    Math.abs(pMin) < 0.25 * peak ? (0.5 * Math.abs(pMin)) / (0.25 * peak) : clamp(1 - Math.max(0, sep - 220) / 400, 0, 1);

  // Residual motion after the gesture.
  const settleN = Math.round(ANALYSIS.settleWindowMs / g.dt);
  let settleSq = 0;
  let settleCount = 0;
  for (let i = e + 1; i < Math.min(n, e + 1 + settleN); i++) {
    settleSq += m[i]! * m[i]!;
    settleCount++;
  }
  const settleRms = settleCount ? Math.sqrt(settleSq / settleCount) : 0;

  // Roughness: high-frequency residual of |a| inside the region (jitter / tremor), relative to the peak.
  let roughSq = 0;
  let roughN = 0;
  for (let i = Math.max(1, s); i <= Math.min(e, n - 2); i++) {
    // Second difference of |a| on the 100 Hz grid: ~0 for smooth profiles, large for jitter/tremor.
    const r = m[i]! - 0.5 * (m[i - 1]! + m[i + 1]!);
    roughSq += r * r;
    roughN++;
  }
  const roughness = roughN ? Math.sqrt(roughSq / roughN) / peak : 1;

  const intervals = d.gaps.length ? d.gaps.slice().sort((a, b) => a - b) : [16.7];
  const medianDt = intervals[Math.floor(intervals.length / 2)]!;

  const features: GestureFeatures = {
    peakAcc: round3(peak),
    timeToPeakMs: round3(peakT - startT),
    durationMs: round3(durationMs),
    posImpulse: round3(pos),
    negImpulse: round3(neg),
    decelRatio: round3(decelRatio),
    decelSharpness: round3(decelSharpness),
    zeroCrossings: crossings,
    extraPeaks,
    tvRatio: round3(tvRatio),
    offAxis: round3(offAxis),
    roughness: round3(roughness),
    settleRms: round3(settleRms),
    settleRatio: round3(settleRms / peak),
    peakRot: round3(peakRot),
    saturated: detectSaturation(d.lin),
    startT,
    peakT,
    endT,
    sampleRateHz: round3(1000 / medianDt),
  };

  // --- Rejections --------------------------------------------------------------------------
  if (crossings >= ANALYSIS.shakeCrossings || extraPeaks >= ANALYSIS.shakeExtraPeaks) return reject('shake', features);
  if (durationMs > ANALYSIS.maxDurationMs) return reject('too_long', features);

  // Activity in the window before the gesture: repeated peaks => shaking/walking; sustained motion => handling.
  const preStart = startT - ANALYSIS.preWindowMs;
  let prePeaks = 0;
  let handSq = 0;
  let handN = 0;
  for (let i = 1; i < s - 1; i++) {
    if (g.t[i]! < preStart) continue;
    if (m[i]! > Math.max(6, 0.45 * peak) && m[i]! >= m[i - 1]! && m[i]! > m[i + 1]!) prePeaks++;
    if (g.t[i]! >= startT - ANALYSIS.handlingWindowMs) {
      handSq += m[i]! * m[i]!;
      handN++;
    }
  }
  if (prePeaks >= 2) return reject('repetitive', features);
  const handRms = handN ? Math.sqrt(handSq / handN) : 0;
  if (handRms > Math.max(3.2, 0.3 * peak)) return reject('handling', features);
  if (opts.notBefore !== undefined && startT < opts.notBefore) return reject('false_start', features);

  return { valid: true, features };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
