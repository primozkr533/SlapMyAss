import type { MotionSample } from './types.js';

/** Compact wire format: [t, ax, ay, az, gx, gy, gz, ra, rb, rg] (nulls for missing fields). */
export type SampleTuple = [number, number | null, number | null, number | null, number | null, number | null, number | null, number | null, number | null, number | null];

const r = (x: number) => Math.round(x * 1000) / 1000;

export function toTuple(s: MotionSample): SampleTuple {
  return [
    r(s.t),
    s.lin ? r(s.lin[0]) : null,
    s.lin ? r(s.lin[1]) : null,
    s.lin ? r(s.lin[2]) : null,
    s.acc ? r(s.acc[0]) : null,
    s.acc ? r(s.acc[1]) : null,
    s.acc ? r(s.acc[2]) : null,
    s.rot ? r(s.rot[0]) : null,
    s.rot ? r(s.rot[1]) : null,
    s.rot ? r(s.rot[2]) : null,
  ];
}

export function fromTuple(t: readonly (number | null)[]): MotionSample {
  const v = (i: number) => t[i] as number | null;
  const tri = (a: number) => (v(a) !== null && v(a + 1) !== null && v(a + 2) !== null ? ([v(a)!, v(a + 1)!, v(a + 2)!] as const) : null);
  return { t: t[0] as number, lin: tri(1), acc: tri(4), rot: tri(7) };
}

/** Bound the samples sent over the network (keeps the latest ones). */
export function capSamples(samples: MotionSample[], max = 560): MotionSample[] {
  if (samples.length <= max) return samples;
  // Decimate uniformly rather than truncating, so the pre-gesture context is preserved.
  const step = samples.length / max;
  const out: MotionSample[] = [];
  for (let i = 0; i < max; i++) out.push(samples[Math.floor(i * step)]!);
  return out;
}
