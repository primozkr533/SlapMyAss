import { io as ioClient, type Socket } from 'socket.io-client';
import { generateFixture, toTuple, type FixtureKind } from '@sma/motion-engine';
import type { RoomPublic } from '@sma/shared';
import { createApp, type AppHandle } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export async function startServer(env: Record<string, string> = {}): Promise<{ url: string; handle: AppHandle }> {
  const config = loadConfig({ PORT: '0', LOG_LEVEL: 'warn', GAME_TIMING_SCALE: '0.05', HOST_GRACE_MS: '400', JOINS_PER_MINUTE: '100000', ROOMS_PER_MINUTE: '100000', STATIC_DIR: '/nonexistent', ...env });
  const handle = await createApp(config);
  await handle.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = handle.app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { url: `http://127.0.0.1:${port}`, handle };
}

export type Res = { ok: boolean; error?: string; [k: string]: unknown };

export class Client {
  socket: Socket;
  state: RoomPublic | null = null;
  events: { event: string; payload: unknown }[] = [];
  private waiters: { pred: (s: RoomPublic) => boolean; resolve: (s: RoomPublic) => void }[] = [];

  constructor(url: string) {
    this.socket = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    this.socket.on('room:state', (s: RoomPublic) => {
      this.state = s;
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(s)) {
          w.resolve(s);
          return false;
        }
        return true;
      });
    });
    this.socket.onAny((event, payload) => {
      if (event !== 'room:state') this.events.push({ event, payload });
    });
  }

  emit(event: string, payload?: unknown): Promise<Res> {
    return new Promise((resolve) => {
      if (payload === undefined) this.socket.emit(event, (r: Res) => resolve(r));
      else this.socket.emit(event, payload, (r: Res) => resolve(r));
    });
  }

  waitFor(pred: (s: RoomPublic) => boolean, timeoutMs = 15000): Promise<RoomPublic> {
    if (this.state && pred(this.state)) return Promise.resolve(this.state);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('waitFor timeout')), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (s) => {
          clearTimeout(t);
          resolve(s);
        },
      });
    });
  }

  close(): void {
    this.socket.close();
  }
}

export class Tv extends Client {
  code = '';
  tvToken = '';
  async create(opts: Record<string, unknown> = {}): Promise<Res> {
    const r = await this.emit('tv:create', { origin: 'https://game.example', ...opts });
    if (r.ok) {
      this.code = r.code as string;
      this.tvToken = r.tvToken as string;
      this.state = r.room as RoomPublic;
    }
    return r;
  }
}

export class Player extends Client {
  id = '';
  token = '';
  async join(code: string, nickname: string, extra: Record<string, unknown> = {}): Promise<Res> {
    const r = await this.emit('player:join', { code, nickname, avatar: 'bolt', ageConfirmed: true, ...extra });
    if (r.ok) {
      this.id = r.playerId as string;
      this.token = r.sessionToken as string;
      this.state = r.room as RoomPublic;
    }
    return r;
  }
  ready(controller: 'motion' | 'touch' = 'motion'): Promise<Res> {
    return this.emit('player:controller', { controller, calibrated: controller === 'motion' });
  }
  async waitMyGo(timeoutMs = 20000): Promise<RoomPublic> {
    return this.waitFor((s) => s.game?.turn?.playerId === this.id && s.game.turn.stage === 'go', timeoutMs);
  }
  /** Performs a synthetic swing for the live attempt (same path as a real phone). */
  async swing(kind: FixtureKind = 'medium', seed = 1, attemptId?: string): Promise<Res> {
    const s = this.state!;
    const turn = s.game!.turn!;
    const id = attemptId ?? turn.attemptId;
    const onset = Math.max(Date.now(), turn.goAt) + 50;
    const samples = generateFixture(kind, { seed, t0: onset - 700, lengthMs: 1800 }).map(toTuple);
    await this.emit('turn:impact', { attemptId: id, peakAcc: 25 });
    return this.emit('turn:submit', { attemptId: id, clockOffsetMs: 0, clientGoAt: turn.goAt, samples });
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
