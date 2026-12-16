import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomPublic } from '@sma/shared';
import { Player, sleep, startServer, Tv, type Client } from './helpers.js';
import type { AppHandle } from '../src/app.js';

let url = '';
let handle: AppHandle;
const clients: Client[] = [];
const mk = <T extends Client>(C: new (u: string) => T) => {
  const c = new C(url);
  clients.push(c);
  return c;
};

beforeAll(async () => {
  ({ url, handle } = await startServer());
});
afterAll(async () => {
  for (const c of clients) c.close();
  await handle.close();
});

async function setupRoom(n: number, mode: string, extra: Record<string, unknown> = {}) {
  const tv = mk(Tv);
  await tv.create();
  const ps: Player[] = [];
  for (let i = 0; i < n; i++) {
    const p = mk(Player);
    const r = await p.join(tv.code, `Player${i + 1}`);
    expect(r.ok).toBe(true);
    ps.push(p);
  }
  const host = ps[0]!;
  for (const p of ps.slice(1)) expect(await host.emit('host:approve', { playerId: p.id })).toMatchObject({ ok: true });
  for (const p of ps) await p.ready();
  expect(await host.emit('host:settings', { mode, ...extra })).toMatchObject({ ok: true });
  await tv.waitFor((s) => s.players.length === n && s.players.every((p) => p.status === 'active' && p.calibrated));
  return { tv, ps, host };
}

/** Drives every player: whenever it is their GO, they swing. */
function autoplay(ps: Player[], kindFor: (p: Player, s: RoomPublic) => 'weak' | 'medium' | 'precise' | 'strong' = () => 'medium') {
  const seen = new Set<string>();
  let seed = 1;
  for (const p of ps) {
    p.socket.on('room:state', (s: RoomPublic) => {
      const t = s.game?.turn;
      if (t && t.playerId === p.id && t.stage === 'go' && !seen.has(t.attemptId)) {
        seen.add(t.attemptId);
        void p.swing(kindFor(p, s), seed++);
      }
    });
  }
}

describe('scenario 1: one phone, classic, 3 attempts, result, rematch', () => {
  it('plays a full game and a rematch', async () => {
    const { tv, ps, host } = await setupRoom(1, 'classic', { attempts: 3 });
    expect(await host.emit('host:character', { characterId: 'kira' })).toMatchObject({ ok: true });
    autoplay(ps, () => 'precise');
    expect(await host.emit('host:start')).toMatchObject({ ok: true });
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 30000);
    const lb = fin.game!.leaderboard;
    expect(lb[0]!.attempts).toBe(3);
    expect(lb[0]!.best).toBeGreaterThan(800);
    expect(fin.game!.winnerIds).toEqual([host.id]);
    expect(fin.game!.history.every((h) => h.outcome === 'scored' && h.components !== null)).toBe(true);
    expect(fin.record?.score).toBe(lb[0]!.best);
    const firstId = fin.game!.id;
    expect(await host.emit('host:rematch')).toMatchObject({ ok: true });
    const fin2 = await tv.waitFor((s) => s.game?.phase === 'finished' && s.game.id !== firstId, 30000);
    expect(fin2.game!.leaderboard[0]!.attempts).toBe(3);
  });
});

describe('attempt security', () => {
  it('rejects duplicate submissions, other players and stale attempt ids', async () => {
    const { tv, ps, host } = await setupRoom(2, 'classic', { attempts: 1 });
    expect(await host.emit('host:start')).toMatchObject({ ok: true });
    const s = await host.waitMyGo();
    const attemptId = s.game!.turn!.attemptId;
    // Not your turn.
    ps[1]!.state = s;
    expect(await ps[1]!.emit('turn:impact', { attemptId, peakAcc: 20 })).toMatchObject({ ok: false, error: 'not_your_turn' });
    // Bogus id.
    expect(await host.emit('turn:impact', { attemptId: 'nope', peakAcc: 20 })).toMatchObject({ ok: false, error: 'stale_attempt' });
    // Valid swing.
    expect(await host.swing('medium', 3)).toMatchObject({ ok: true });
    // Replay of the same attempt.
    expect(await host.swing('precise', 4, attemptId)).toMatchObject({ ok: false, error: 'attempt_used' });
    const after = await tv.waitFor((st) => st.game!.history.length === 1);
    expect(after.game!.history[0]!.attemptId).toBe(attemptId);
  });

  it('invalid gestures (shaking) are rejected without consuming the attempt', async () => {
    const { host } = await setupRoom(1, 'classic', { attempts: 1 });
    await host.emit('host:start');
    await host.waitMyGo();
    const r = await host.swing('shaking' as 'medium', 9);
    expect(r).toMatchObject({ ok: false, error: 'shake' });
    const s = await host.waitFor((st) => st.game?.turn?.stage === 'go');
    expect(s.game!.history).toHaveLength(0);
    expect(await host.swing('medium', 10)).toMatchObject({ ok: true });
  });

  it('a gesture before GO is a false start', async () => {
    const { host } = await setupRoom(1, 'classic', { attempts: 1 });
    await host.emit('host:start');
    const s = await host.waitMyGo();
    const t = s.game!.turn!;
    const { generateFixture, toTuple } = await import('@sma/motion-engine');
    const samples = generateFixture('medium', { t0: t.goAt - 3000, lengthMs: 1800 }).map(toTuple);
    expect(await host.emit('turn:submit', { attemptId: t.attemptId, clockOffsetMs: 0, clientGoAt: t.goAt, samples })).toMatchObject({
      ok: false,
      error: 'false_start',
    });
  });
});

describe('scenario 2: ten players, tournament', () => {
  it('approves ten players and completes a tournament with a single winner', async () => {
    const { tv, ps, host } = await setupRoom(10, 'tournament');
    autoplay(ps, (p) => (Number(p.state?.players.find((x) => x.id === p.id)?.nickname.slice(6)) % 3 === 0 ? 'precise' : 'medium'));
    expect(await host.emit('host:start')).toMatchObject({ ok: true });
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 120000);
    expect(fin.game!.winnerIds).toHaveLength(1);
    const lb = fin.game!.leaderboard;
    expect(lb).toHaveLength(10);
    expect(lb.filter((e) => e.eliminated)).toHaveLength(9);
    expect(lb[0]!.playerId).toBe(fin.game!.winnerIds[0]);
  }, 150000);
});

describe('scenario 4: disconnect and reconnect during a turn', () => {
  it('restores the turn and rejects the duplicate', async () => {
    const { tv, ps, host } = await setupRoom(2, 'classic', { attempts: 1 });
    await host.emit('host:start');
    await host.waitMyGo();
    const attemptId = host.state!.game!.turn!.attemptId;
    host.close();
    const waiting = await tv.waitFor((s) => s.game?.turn?.waitingForReconnectUntil !== null && s.game?.turn?.waitingForReconnectUntil !== undefined);
    expect(waiting.game!.turn!.playerId).toBe(host.id);
    const again = mk(Player);
    const r = await again.emit('player:resume', { code: tv.code, sessionToken: host.token });
    expect(r).toMatchObject({ ok: true, playerId: host.id });
    again.id = host.id;
    const s = await again.waitMyGo();
    expect(s.game!.turn!.attemptId).toBe(attemptId);
    expect(await again.swing('precise', 2)).toMatchObject({ ok: true });
    expect(await again.swing('precise', 3, attemptId)).toMatchObject({ ok: false, error: 'attempt_used' });
    void ps;
  });

  it('host can skip a disconnected player; no score is awarded', async () => {
    const { tv, ps, host } = await setupRoom(2, 'classic', { attempts: 1 });
    await host.emit('host:start');
    // Second player disconnects before their turn.
    const second = ps[1]!;
    second.close();
    autoplay([host]);
    const s = await tv.waitFor((st) => st.game?.turn?.playerId === second.id && st.game.turn.waitingForReconnectUntil !== null, 30000);
    expect(s.game!.turn!.playerId).toBe(second.id);
    expect(await host.emit('host:skip', { playerId: second.id })).toMatchObject({ ok: true });
    const fin = await tv.waitFor((st) => st.game?.phase === 'finished', 30000);
    const rec = fin.game!.history.find((h) => h.playerId === second.id)!;
    expect(rec.outcome).toBe('skipped');
    expect(rec.score).toBeNull();
  });
});

describe('scenario 5: touch fallback controller', () => {
  const swipe = (t0: number) =>
    Array.from({ length: 13 }, (_, i) => {
      const tau = i / 12;
      const pos = 10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5;
      return [t0 + tau * 180, 200, 100 + pos * 420] as [number, number, number];
    });

  it('completes a full game with touch controls', async () => {
    const tv = mk(Tv);
    await tv.create();
    const host = mk(Player);
    await host.join(tv.code, 'Toucher');
    await host.ready('touch');
    await host.emit('host:settings', { mode: 'classic', attempts: 3 });
    const seen = new Set<string>();
    host.socket.on('room:state', (s: RoomPublic) => {
      const t = s.game?.turn;
      if (t && t.playerId === host.id && t.stage === 'go' && !seen.has(t.attemptId)) {
        seen.add(t.attemptId);
        void host.emit('turn:submitTouch', { attemptId: t.attemptId, clockOffsetMs: 0, clientGoAt: t.goAt, points: swipe(Math.max(Date.now(), t.goAt) + 300), viewport: [400, 800] });
      }
    });
    expect(await host.emit('host:start')).toMatchObject({ ok: true });
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 30000);
    expect(fin.game!.history).toHaveLength(3);
    expect(fin.game!.history.every((h) => h.controller === 'touch' && h.score !== null)).toBe(true);
    expect(fin.game!.leaderboard[0]!.controller).toBe('touch');
  });

  it('touch players are unranked when the host disables competitive touch play', async () => {
    const { tv, ps, host } = await setupRoom(1, 'classic', { attempts: 1, allowTouchCompetitive: false });
    const t2 = mk(Player);
    await t2.join(tv.code, 'Touchy');
    await host.emit('host:approve', { playerId: t2.id });
    await t2.ready('touch');
    autoplay(ps, () => 'weak');
    const seen = new Set<string>();
    t2.socket.on('room:state', (s: RoomPublic) => {
      const t = s.game?.turn;
      if (t && t.playerId === t2.id && t.stage === 'go' && !seen.has(t.attemptId)) {
        seen.add(t.attemptId);
        void t2.emit('turn:submitTouch', { attemptId: t.attemptId, clockOffsetMs: 0, clientGoAt: t.goAt, points: swipe(Math.max(Date.now(), t.goAt) + 300), viewport: [400, 800] });
      }
    });
    await host.emit('host:start');
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 30000);
    expect(fin.game!.winnerIds).toEqual([host.id]);
    expect(fin.game!.leaderboard.find((e) => e.playerId === t2.id)!.unranked).toBe(true);
  });
});

describe('precision and party modes over the network', () => {
  it('precision mode completes and ranks by total difference', async () => {
    const { tv, ps, host } = await setupRoom(3, 'precision', { rounds: 3 });
    autoplay(ps);
    await host.emit('host:start');
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 60000);
    const lb = fin.game!.leaderboard;
    for (let i = 1; i < lb.length; i++) expect(lb[i]!.diffTotal).toBeGreaterThanOrEqual(lb[i - 1]!.diffTotal);
  }, 70000);

  it('party mode completes with challenge points', async () => {
    const { tv, ps, host } = await setupRoom(3, 'party', { rounds: 3 });
    autoplay(ps);
    await host.emit('host:start');
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 60000);
    expect(fin.game!.leaderboard.reduce((a, e) => a + e.points, 0)).toBeGreaterThan(0);
  }, 70000);
});

describe('pause, resume and demo players', () => {
  it('pause stops the clock and resume continues', async () => {
    const { tv, host } = await setupRoom(1, 'classic', { attempts: 1 });
    await host.emit('host:start');
    await host.waitMyGo();
    expect(await host.emit('host:pause')).toMatchObject({ ok: true });
    const paused = await tv.waitFor((s) => s.game?.paused === true);
    await sleep(300);
    expect(tv.state!.game!.turn!.attemptId).toBe(paused.game!.turn!.attemptId);
    expect(await host.emit('host:resume')).toMatchObject({ ok: true });
    await tv.waitFor((s) => s.game?.paused === false);
  });

  it('demo players (bots) go through the same scoring path', async () => {
    const tv = mk(Tv);
    await tv.create();
    const host = mk(Player);
    await host.join(tv.code, 'Host');
    await host.ready();
    await host.emit('host:addBot');
    await host.emit('host:addBot');
    await host.emit('host:settings', { attempts: 1 });
    autoplay([host]);
    await host.emit('host:start');
    const fin = await tv.waitFor((s) => s.game?.phase === 'finished', 60000);
    const bots = fin.players.filter((p) => p.isBot).map((p) => p.id);
    const botRecs = fin.game!.history.filter((h) => bots.includes(h.playerId));
    expect(botRecs).toHaveLength(2);
    expect(botRecs.every((h) => h.components !== null || h.outcome === 'missed')).toBe(true);
  }, 70000);

  it('demo TV room plays games automatically', async () => {
    const tv = mk(Tv);
    await tv.create({ demo: true });
    expect(tv.state!.players.filter((p) => p.isBot)).toHaveLength(4);
    const s = await tv.waitFor((st) => (st.game?.history.length ?? 0) >= 1, 30000);
    expect(s.game!.history[0]!.score).not.toBeUndefined();
  }, 40000);
});
