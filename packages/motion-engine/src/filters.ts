import type { Vec3 } from './types.js';

/** Time-constant aware exponential low-pass filter (robust to variable sample rates). */
export class LowPass3 {
  private v: [number, number, number] | null = null;
  constructor(private readonly tauMs: number) {}
  reset(v: Vec3 | null = null): void {
    this.v = v ? [v[0], v[1], v[2]] : null;
  }
  update(x: Vec3, dtMs: number): Vec3 {
    if (!this.v) {
      this.v = [x[0], x[1], x[2]];
      return this.v;
    }
    const a = 1 - Math.exp(-Math.max(0, dtMs) / this.tauMs);
    this.v[0] += a * (x[0] - this.v[0]);
    this.v[1] += a * (x[1] - this.v[1]);
    this.v[2] += a * (x[2] - this.v[2]);
    return this.v;
  }
  get value(): Vec3 | null {
    return this.v;
  }
}

export class LowPass1 {
  private v: number | null = null;
  constructor(private readonly tauMs: number) {}
  reset(): void {
    this.v = null;
  }
  update(x: number, dtMs: number): number {
    if (this.v === null) return (this.v = x);
    const a = 1 - Math.exp(-Math.max(0, dtMs) / this.tauMs);
    this.v += a * (x - this.v);
    return this.v;
  }
  get value(): number | null {
    return this.v;
  }
}

/** High-pass = input - low-pass. Used to strip slow drift / residual gravity. */
export class HighPass3 {
  private lp: LowPass3;
  constructor(tauMs: number) {
    this.lp = new LowPass3(tauMs);
  }
  reset(): void {
    this.lp.reset();
  }
  update(x: Vec3, dtMs: number): Vec3 {
    const l = this.lp.update(x, dtMs);
    return [x[0] - l[0], x[1] - l[1], x[2] - l[2]];
  }
}

export const mag = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
