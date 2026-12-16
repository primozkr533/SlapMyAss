import type { Socket } from 'socket.io-client';
import { emitAck } from './socket';

/** Client wall clock in ms, using the monotonic performance clock (same base as DeviceMotion timestamps). */
export const clientNow = () => performance.timeOrigin + performance.now();

/**
 * NTP-style clock sync: offset = server - client, from the lowest-RTT ping of a burst.
 * Re-runs periodically; the best (lowest RTT) recent sample wins.
 */
export class ClockSync {
  offset = 0;
  rtt = 0;
  synced = false;
  private samples: { offset: number; rtt: number; at: number }[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private socket: Socket) {}

  async burst(n = 5): Promise<void> {
    for (let i = 0; i < n; i++) {
      const t0 = clientNow();
      const r = await emitAck<{ t: number; server: number }>(this.socket, 'ping', { t: t0 }, 3000);
      const t1 = clientNow();
      if (!r.ok) continue;
      const rtt = t1 - t0;
      this.samples.push({ offset: r.server - (t0 + rtt / 2), rtt, at: t1 });
    }
    const recent = this.samples.filter((s) => clientNow() - s.at < 120_000).sort((a, b) => a.rtt - b.rtt);
    this.samples = recent.slice(0, 12);
    const best = recent[0];
    if (best) {
      this.offset = best.offset;
      this.rtt = best.rtt;
      this.synced = true;
    }
  }

  start(): void {
    void this.burst(6);
    this.timer = setInterval(() => void this.burst(3), 15_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Server time now. */
  serverNow(): number {
    return clientNow() + this.offset;
  }
}
