/** Rolling latency statistics exposed on /api/metrics. */
export class Rolling {
  private values: number[] = [];
  constructor(private readonly max = 500) {}
  push(v: number): void {
    if (!Number.isFinite(v)) return;
    this.values.push(v);
    if (this.values.length > this.max) this.values.shift();
  }
  summary() {
    const s = [...this.values].sort((a, b) => a - b);
    const q = (p: number) => (s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 10) / 10 : null);
    return { n: s.length, p50: q(0.5), p90: q(0.9), p99: q(0.99), max: s.length ? s[s.length - 1] : null };
  }
}

export const metrics = {
  /** Phone: acceleration peak -> impact event sent (detection latency, client measured). */
  detection: new Rolling(),
  /** Peak (client clock mapped to server clock) -> impact received on the server. */
  phoneToServer: new Rolling(),
  /** Server processing time of a full submission (analysis + scoring + state update). */
  serverProcessing: new Rolling(),
  /** Peak -> TV rendered the impact frame (end-to-end, via TV clock offset). */
  peakToTvRender: new Rolling(),
  /** Socket round trip times reported by clients. */
  rtt: new Rolling(),
  /** TV: impact received -> first rendered frame. */
  tvRender: new Rolling(),
  /** TV: impact -> slap sound scheduled. */
  tvAudio: new Rolling(),
};

export function metricsSnapshot() {
  return Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, v.summary()]));
}
