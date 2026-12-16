/**
 * Load test: N rooms x M controllers playing a full Classic game concurrently over real
 * Socket.IO connections against a running server (default 10 x 10, real game timing).
 *
 *   pnpm build && pnpm start            # in one terminal
 *   pnpm loadtest -- --url http://localhost:3000 --rooms 10 --players 10 --attempts 1
 *
 * Each simulated controller joins, gets approved by the host, reports a calibrated motion
 * controller, and on its turn sends the low-latency impact event followed by a full
 * synthetic sensor window (same payload size as a real phone). Reports ack latencies,
 * state-broadcast delay, server memory and errors.
 */
import { io, type Socket } from 'socket.io-client';
import { generateFixture, toTuple, type FixtureKind } from '../packages/motion-engine/src/index.js';
import type { RoomPublic } from '../packages/shared/src/index.js';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const URL_ = arg('url', 'http://localhost:3000');
const ROOMS = Number(arg('rooms', '10'));
const PLAYERS = Number(arg('players', '10'));
const ATTEMPTS = Number(arg('attempts', '1'));

const lat: Record<string, number[]> = { join: [], approve: [], impactAck: [], submitAck: [], stateDelay: [], ping: [] };
let errors = 0;
const errorKinds: Record<string, number> = {};
const fail = (k: string) => {
  errors++;
  errorKinds[k] = (errorKinds[k] ?? 0) + 1;
};

function client(): Socket {
  return io(URL_, { transports: ['websocket'], forceNew: true, reconnection: false });
}
function ack<T = Record<string, unknown>>(s: Socket, ev: string, payload?: unknown, bucket?: string): Promise<{ ok: boolean; error?: string } & T> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    s.timeout(10_000).emit(ev, payload ?? {}, (err: unknown, r: { ok: boolean; error?: string } & T) => {
      if (bucket) lat[bucket]!.push(performance.now() - t0);
      if (err) {
        fail(`${ev}:timeout`);
        resolve({ ok: false, error: 'timeout' } as { ok: boolean } & T);
      } else {
        if (!r.ok) fail(`${ev}:${r.error}`);
        resolve(r);
      }
    });
  });
}
const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};

async function runRoom(r: number): Promise<{ finished: boolean; attempts: number; ms: number }> {
  const t0 = Date.now();
  const tv = client();
  await new Promise((res) => tv.once('connect', res));
  const created = await ack<{ code: string; room: RoomPublic }>(tv, 'tv:create', { origin: 'https://load.test' });
  if (!created.ok) return { finished: false, attempts: 0, ms: 0 };
  const code = created.code;
  let finished = false;
  let scored = 0;
  tv.on('room:state', (s: RoomPublic) => {
    lat.stateDelay!.push(Date.now() - s.serverTime);
    if (s.game?.phase === 'finished') finished = true;
  });

  const players: { s: Socket; id: string; state: RoomPublic | null; lastAttempt: string | null }[] = [];
  for (let i = 0; i < PLAYERS; i++) {
    const s = client();
    await new Promise((res) => s.once('connect', res));
    const j = await ack<{ playerId: string; room: RoomPublic }>(s, 'player:join', { code, nickname: `R${r}P${i}`, avatar: 'bolt', ageConfirmed: true }, 'join');
    if (!j.ok) continue;
    const p = { s, id: j.playerId, state: j.room, lastAttempt: null as string | null };
    players.push(p);
    s.on('room:state', (st: RoomPublic) => {
      p.state = st;
      const t = st.game?.turn;
      if (t && t.playerId === p.id && t.stage === 'go' && p.lastAttempt !== t.attemptId) {
        p.lastAttempt = t.attemptId;
        void swing(p.s, t.attemptId, t.goAt, i);
      }
    });
  }
  const host = players[0]!;
  for (const p of players.slice(1)) await ack(host.s, 'host:approve', { playerId: p.id }, 'approve');
  await Promise.all(players.map((p) => ack(p.s, 'player:controller', { controller: 'motion', calibrated: true, sensitivity: 1 })));
  await ack(host.s, 'host:settings', { attempts: ATTEMPTS });
  const pingTimer = setInterval(() => players.forEach((p) => void ack(p.s, 'ping', { t: Date.now() }, 'ping')), 5000);

  async function swing(s: Socket, attemptId: string, goAt: number, seed: number) {
    const kinds: FixtureKind[] = ['weak', 'medium', 'strong', 'precise'];
    const onset = Math.max(Date.now(), goAt) + 350 + Math.random() * 500;
    await new Promise((res) => setTimeout(res, onset - Date.now() + 250));
    await ack(s, 'turn:impact', { attemptId, peakAcc: 24, peakAt: onset + 200, detectionMs: 20 }, 'impactAck');
    await new Promise((res) => setTimeout(res, 300));
    const samples = generateFixture(kinds[seed % kinds.length]!, { seed: seed + 1, t0: onset - 700, lengthMs: 1800 }).map(toTuple);
    const res = await ack(s, 'turn:submit', { attemptId, clockOffsetMs: 0, clientGoAt: goAt, samples }, 'submitAck');
    if (res.ok) scored++;
  }

  await ack(host.s, 'host:start', {});
  const deadline = Date.now() + 15 * 60_000;
  while (!finished && Date.now() < deadline) await new Promise((res) => setTimeout(res, 500));
  clearInterval(pingTimer);
  await ack(host.s, 'host:endSession', {});
  players.forEach((p) => p.s.close());
  tv.close();
  return { finished, attempts: scored, ms: Date.now() - t0 };
}

const started = Date.now();
const memSamples: number[] = [];
const memTimer = setInterval(async () => {
  try {
    const m = (await (await fetch(`${URL_}/api/metrics`)).json()) as { memoryMB: { rss: number } };
    memSamples.push(m.memoryMB.rss);
  } catch {
    fail('metrics');
  }
}, 2000);
console.log(`load test: ${ROOMS} rooms x ${PLAYERS} controllers, ${ATTEMPTS} attempt(s) each, against ${URL_}`);
const results = await Promise.all(Array.from({ length: ROOMS }, (_, r) => runRoom(r)));
clearInterval(memTimer);
const metrics = (await (await fetch(`${URL_}/api/metrics`)).json()) as Record<string, unknown>;
const summary = {
  rooms: ROOMS,
  controllersPerRoom: PLAYERS,
  sockets: ROOMS * (PLAYERS + 1),
  roomsFinished: results.filter((r) => r.finished).length,
  attemptsScored: results.reduce((a, r) => a + r.attempts, 0),
  attemptsExpected: ROOMS * PLAYERS * ATTEMPTS,
  durationS: Math.round((Date.now() - started) / 1000),
  errors,
  errorKinds,
  latencyMs: Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, { n: v.length, p50: pct(v, 50), p95: pct(v, 95), p99: pct(v, 99), max: pct(v, 100) }])),
  serverRssMB: { max: Math.max(...memSamples), last: memSamples.at(-1) },
  serverMetrics: (metrics as { latencyMs: unknown }).latencyMs,
};
console.log(JSON.stringify(summary, null, 2));
process.exit(summary.roomsFinished === ROOMS && errors === 0 ? 0 : 1);
