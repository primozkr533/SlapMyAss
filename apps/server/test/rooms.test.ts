import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_PLAYERS } from '@sma/shared';
import { Player, sleep, startServer, Tv, type Client } from './helpers.js';
import type { AppHandle } from '../src/app.js';

let url = '';
let handle: AppHandle;
const clients: Client[] = [];
const tv = () => {
  const c = new Tv(url);
  clients.push(c);
  return c;
};
const player = () => {
  const c = new Player(url);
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

describe('rooms', () => {
  it('a TV creates a room with a 6-character code and QR join URL', async () => {
    const t = tv();
    const r = await t.create();
    expect(r.ok).toBe(true);
    expect(t.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(t.state!.joinUrl).toBe(`https://game.example/j/${t.code}`);
    expect(t.state!.players).toHaveLength(0);
  });

  it('first player becomes host, later players wait for approval', async () => {
    const t = tv();
    await t.create();
    const a = player();
    const b = player();
    const ra = await a.join(t.code, 'Alice');
    expect(ra.isHost).toBe(true);
    expect(ra.status).toBe('active');
    const rb = await b.join(t.code, 'Bob');
    expect(rb.isHost).toBe(false);
    expect(rb.status).toBe('pending');
    await sleep(50);
    expect(a.events.some((e) => e.event === 'host:request')).toBe(true);
    expect(await b.emit('host:approve', { playerId: b.id })).toMatchObject({ ok: false, error: 'not_host' });
    expect(await a.emit('host:approve', { playerId: b.id })).toMatchObject({ ok: true });
    await sleep(50);
    expect(b.events.some((e) => e.event === 'player:approved')).toBe(true);
    const s = await t.waitFor((s) => s.players.length === 2 && s.players.every((p) => p.status === 'active'));
    expect(s.hostId).toBe(a.id);
  });

  it('concurrent joins assign exactly one host (atomic)', async () => {
    const t = tv();
    await t.create();
    const ps = Array.from({ length: 8 }, () => player());
    const results = await Promise.all(ps.map((p, i) => p.join(t.code, `P${i}`)));
    expect(results.filter((r) => r.isHost)).toHaveLength(1);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('host can decline a player', async () => {
    const t = tv();
    await t.create();
    const a = player();
    const b = player();
    await a.join(t.code, 'Host');
    await b.join(t.code, 'Nope');
    expect(await a.emit('host:decline', { playerId: b.id })).toMatchObject({ ok: true });
    await sleep(50);
    expect(b.events.some((e) => e.event === 'player:declined')).toBe(true);
    const s = await t.waitFor((s) => s.players.length === 1);
    expect(s.players[0]!.nickname).toBe('Host');
  });

  it('enforces the maximum of 10 players', async () => {
    const t = tv();
    await t.create();
    const ps = Array.from({ length: MAX_PLAYERS + 1 }, () => player());
    const res = [];
    for (const [i, p] of ps.entries()) res.push(await p.join(t.code, `N${i}`));
    expect(res.slice(0, MAX_PLAYERS).every((r) => r.ok)).toBe(true);
    expect(res[MAX_PLAYERS]).toMatchObject({ ok: false, error: 'room_full' });
  });

  it('locked rooms refuse new players', async () => {
    const t = tv();
    await t.create();
    const a = player();
    await a.join(t.code, 'Host');
    await a.emit('host:lock', { locked: true });
    const b = player();
    expect(await b.join(t.code, 'Late')).toMatchObject({ ok: false, error: 'room_locked' });
  });

  it('unknown room codes are rejected and payloads are validated', async () => {
    const p = player();
    expect(await p.join('ZZZZZZ', 'X')).toMatchObject({ ok: false, error: 'room_not_found' });
    expect(await p.emit('player:join', { code: 'AB', nickname: '' })).toMatchObject({ ok: false, error: 'invalid_payload' });
    expect(await p.emit('player:join', { code: 'ABCDEF', nickname: 'x', avatar: 'bolt' })).toMatchObject({ ok: false, error: 'invalid_payload' });
  });

  it('sanitises nicknames and de-duplicates them', async () => {
    const t = tv();
    await t.create();
    const a = player();
    const b = player();
    await a.join(t.code, '  <b>Max</b>​  ');
    await b.join(t.code, 'bMax/b');
    const s = await t.waitFor((s) => s.players.length === 2);
    expect(s.players[0]!.nickname).toBe('bMax/b'.replace('/', ''));
    expect(s.players[1]!.nickname).not.toBe(s.players[0]!.nickname);
  });

  it('rooms are isolated: players, characters and settings never leak', async () => {
    const t1 = tv();
    const t2 = tv();
    await t1.create();
    await t2.create();
    expect(t1.code).not.toBe(t2.code);
    const a = player();
    const b = player();
    await a.join(t1.code, 'A');
    await b.join(t2.code, 'B');
    await a.emit('host:character', { characterId: 'kira' });
    await a.emit('host:settings', { mode: 'tournament' });
    const s1 = await t1.waitFor((s) => s.characterId === 'kira');
    await sleep(80);
    expect(s1.players.map((p) => p.nickname)).toEqual(['A']);
    expect(t2.state!.players.map((p) => p.nickname)).toEqual(['B']);
    expect(t2.state!.characterId).toBe('luna');
    expect(t2.state!.settings.mode).toBe('classic');
    // A player of room 1 cannot act on room 2.
    expect(await a.emit('host:approve', { playerId: b.id })).toMatchObject({ ok: false });
  });

  it('host can select characters, game mode and audio settings; non-hosts cannot', async () => {
    const t = tv();
    await t.create();
    const a = player();
    const b = player();
    await a.join(t.code, 'H');
    await b.join(t.code, 'G');
    await a.emit('host:approve', { playerId: b.id });
    expect(await a.emit('host:character', { characterId: 'valentina' })).toMatchObject({ ok: true });
    expect(await a.emit('host:settings', { mode: 'precision', rounds: 5, precisionDifficulty: 'hard' })).toMatchObject({ ok: true });
    expect(await a.emit('host:settings', { attempts: 7 })).toMatchObject({ ok: false, error: 'invalid_payload' });
    expect(await a.emit('host:audio', { music: 0.2, voiceOn: false })).toMatchObject({ ok: true });
    expect(await b.emit('host:character', { characterId: 'kira' })).toMatchObject({ ok: false, error: 'not_host' });
    const s = await t.waitFor((s) => s.characterId === 'valentina' && s.settings.mode === 'precision');
    expect(s.settings.rounds).toBe(5);
    expect(s.settings.audio.voiceOn).toBe(false);
    expect(t.events.some((e) => e.event === 'tv:preview')).toBe(true);
  });

  it('host transfer, remove player and end session', async () => {
    const t = tv();
    await t.create();
    const a = player();
    const b = player();
    const c = player();
    await a.join(t.code, 'A');
    await b.join(t.code, 'B');
    await c.join(t.code, 'C');
    await a.emit('host:approve', { playerId: b.id });
    await a.emit('host:approve', { playerId: c.id });
    expect(await a.emit('host:transfer', { playerId: b.id })).toMatchObject({ ok: true });
    expect(await a.emit('host:remove', { playerId: c.id })).toMatchObject({ ok: false, error: 'not_host' });
    expect(await b.emit('host:remove', { playerId: c.id })).toMatchObject({ ok: true });
    await sleep(50);
    expect(c.events.some((e) => e.event === 'player:removed')).toBe(true);
    expect(await b.emit('host:endSession')).toMatchObject({ ok: true });
    await sleep(50);
    expect(t.events.some((e) => e.event === 'room:closed')).toBe(true);
    const d = player();
    expect(await d.join(t.code, 'D')).toMatchObject({ ok: false, error: 'session_ended' });
  });

  it('TV refresh reclaims the same room with its token', async () => {
    const t = tv();
    await t.create();
    const a = player();
    await a.join(t.code, 'A');
    t.close();
    const t2 = tv();
    const r = await t2.create({ code: t.code, tvToken: t.tvToken });
    expect(r.ok).toBe(true);
    expect(t2.code).toBe(t.code);
    expect(t2.state!.players).toHaveLength(1);
    const t3 = tv();
    const r3 = await t3.create({ code: t.code, tvToken: 'x'.repeat(32) });
    expect(t3.code).not.toBe(t.code);
    expect(r3.ok).toBe(true);
  });

  it('host disconnect transfers host after the grace period', async () => {
    const t = tv();
    await t.create();
    const a = player();
    const b = player();
    await a.join(t.code, 'A');
    await b.join(t.code, 'B');
    await a.emit('host:approve', { playerId: b.id });
    a.close();
    const s = await t.waitFor((s) => s.hostId === b.id, 3000);
    expect(s.hostId).toBe(b.id);
  });

  it('player reconnects with its session token (identity restored)', async () => {
    const t = tv();
    await t.create();
    const a = player();
    await a.join(t.code, 'A');
    await t.waitFor((s) => s.players.length === 1);
    a.close();
    await t.waitFor((s) => s.players[0]!.connected === false);
    const a2 = player();
    const r = await a2.emit('player:resume', { code: t.code, sessionToken: a.token });
    expect(r).toMatchObject({ ok: true, playerId: a.id, isHost: true });
    await t.waitFor((s) => s.players[0]!.connected === true);
    const bad = player();
    expect(await bad.emit('player:resume', { code: t.code, sessionToken: 'y'.repeat(32) })).toMatchObject({ ok: false, error: 'not_member' });
  });

  it('rate limits event floods', async () => {
    const p = player();
    const res = await Promise.all(Array.from({ length: 80 }, () => p.emit('ping', { t: 1 })));
    expect(res.some((r) => r.error === 'rate_limited')).toBe(true);
  });
});
