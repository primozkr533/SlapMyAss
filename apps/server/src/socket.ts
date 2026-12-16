import type { Server, Socket } from 'socket.io';
import type { ZodType } from 'zod';
import {
  AudioPatchSchema,
  CharacterSchema,
  ControllerSchema,
  ImpactSchema,
  JoinSchema,
  LatencySchema,
  PingSchema,
  PlayerIdSchema,
  ResumeSchema,
  SettingsPatchSchema,
  SubmitMotionSchema,
  SubmitTouchSchema,
  TvCreateSchema,
  type ErrorCode,
} from '@sma/shared';
import { z } from 'zod';
import type { Config } from './config.js';
import { metrics } from './metrics.js';
import { KeyedLimiter, TokenBucket } from './rateLimit.js';
import { newToken, type Room, type RoomTransport } from './rooms/Room.js';
import type { RoomManager } from './rooms/RoomManager.js';

interface SocketData {
  role?: 'tv' | 'player';
  code?: string;
  playerId?: string;
  bucket: TokenBucket;
  heavyBucket: TokenBucket;
}

type Ack = (res: unknown) => void;
const noop: Ack = () => {};

const tvChannel = (code: string) => `tv:${code}`;
const roomChannel = (code: string) => `room:${code}`;
const playerChannel = (code: string, id: string) => `p:${code}:${id}`;

export function attachSocketHandlers(io: Server, rooms: RoomManager, config: Config): void {
  const createLimiter = new KeyedLimiter(config.roomsPerMinute, config.roomsPerMinute / 60);
  const joinLimiter = new KeyedLimiter(config.joinsPerMinute, config.joinsPerMinute / 60);

  const transportFor = (code: string): RoomTransport => ({
    broadcastState(room: Room) {
      io.to(roomChannel(code)).emit('room:state', room.toPublic());
    },
    toPlayer(playerId, event, payload) {
      io.to(playerChannel(code, playerId)).emit(event, payload);
    },
    toTv(event, payload) {
      io.to(tvChannel(code)).emit(event, payload);
    },
    toRoom(event, payload) {
      io.to(roomChannel(code)).emit(event, payload);
    },
    closeRoom(reason) {
      io.to(roomChannel(code)).emit('room:closed', { reason });
    },
  });

  const ipOf = (s: Socket) => {
    const fwd = config.trustProxy ? String(s.handshake.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() : '';
    return fwd || s.handshake.address;
  };

  io.on('connection', (socket: Socket) => {
    const data = socket.data as SocketData;
    data.bucket = new TokenBucket(40, 20);
    data.heavyBucket = new TokenBucket(6, 3);

    /** Validated, rate-limited handler registration. */
    function on<T>(event: string, schema: ZodType<T> | null, handler: (payload: T, ack: Ack) => void, heavy = false): void {
      socket.on(event, (raw: unknown, maybeAck?: unknown) => {
        const ack: Ack = typeof maybeAck === 'function' ? (maybeAck as Ack) : typeof raw === 'function' ? (raw as Ack) : noop;
        if (!data.bucket.take() || (heavy && !data.heavyBucket.take())) return ack({ ok: false, error: 'rate_limited' satisfies ErrorCode });
        let payload = raw as T;
        if (schema) {
          const parsed = schema.safeParse(raw);
          if (!parsed.success) return ack({ ok: false, error: 'invalid_payload' satisfies ErrorCode });
          payload = parsed.data;
        }
        try {
          handler(payload, ack);
        } catch (e) {
          console.error(`handler ${event} failed`, e);
          ack({ ok: false, error: 'bad_state' satisfies ErrorCode });
        }
      });
    }

    const currentRoom = (): Room | null => (data.code ? (rooms.get(data.code) ?? null) : null);
    const asPlayer = (ack: Ack): { room: Room; playerId: string } | null => {
      const room = currentRoom();
      if (!room || data.role !== 'player' || !data.playerId || !room.players.has(data.playerId)) {
        ack({ ok: false, error: 'not_member' satisfies ErrorCode });
        return null;
      }
      return { room, playerId: data.playerId };
    };
    const asHost = (ack: Ack): Room | null => {
      const m = asPlayer(ack);
      if (!m) return null;
      if (!m.room.isHost(m.playerId)) {
        ack({ ok: false, error: 'not_host' satisfies ErrorCode });
        return null;
      }
      return m.room;
    };
    const result = (ack: Ack, err: ErrorCode | string | null) => ack(err ? { ok: false, error: err } : { ok: true });

    // ------------------------------------------------------------------ TV
    on('tv:create', TvCreateSchema, (p, ack) => {
      // Reclaim an existing room after a TV refresh.
      if (p.code && p.tvToken) {
        const existing = rooms.get(p.code);
        if (existing && !existing.sessionEnded && existing.checkTvToken(p.tvToken)) {
          bindTv(existing);
          return ack({ ok: true, code: existing.code, tvToken: p.tvToken, room: existing.toPublic() });
        }
      }
      if (!createLimiter.take(ipOf(socket))) return ack({ ok: false, error: 'rate_limited' });
      const tvToken = newToken();
      const base = config.publicUrl ?? (p.origin ? new URL(p.origin).origin : `http://localhost:${config.port}`);
      const room = rooms.create(tvToken, base, transportFor, !!p.demo);
      if (!room) return ack({ ok: false, error: 'room_full' });
      if (p.language) room.settings.language = p.language;
      bindTv(room);
      ack({ ok: true, code: room.code, tvToken, room: room.toPublic() });
    });

    function bindTv(room: Room) {
      data.role = 'tv';
      data.code = room.code;
      if (room.tvSocketId && room.tvSocketId !== socket.id) io.sockets.sockets.get(room.tvSocketId)?.leave(tvChannel(room.code));
      room.tvSocketId = socket.id;
      room.tvConnected = true;
      void socket.join([tvChannel(room.code), roomChannel(room.code)]);
      room.changed();
    }

    // ------------------------------------------------------------------ Players
    on('player:join', JoinSchema, (p, ack) => {
      if (!joinLimiter.take(ipOf(socket))) return ack({ ok: false, error: 'rate_limited' });
      const room = rooms.get(p.code);
      if (!room) return ack({ ok: false, error: 'room_not_found' });
      if (p.sessionToken) {
        const existing = room.findByToken(p.sessionToken);
        if (existing) {
          bindPlayer(room, existing.id);
          room.resume(existing, socket.id);
          return ack({ ok: true, playerId: existing.id, sessionToken: p.sessionToken, status: existing.status, isHost: room.isHost(existing.id), room: room.toPublic() });
        }
      }
      const res = room.join(p.nickname, p.avatar, socket.id);
      if (!res.ok) return ack(res);
      bindPlayer(room, res.result.playerId);
      ack({ ok: true, ...res.result, room: room.toPublic() });
    });

    on('player:resume', ResumeSchema, (p, ack) => {
      const room = rooms.get(p.code);
      if (!room) return ack({ ok: false, error: 'room_not_found' });
      if (room.sessionEnded) return ack({ ok: false, error: 'session_ended' });
      const existing = room.findByToken(p.sessionToken);
      if (!existing) return ack({ ok: false, error: 'not_member' });
      // Kick a stale socket of the same player (e.g. a second tab).
      if (existing.socketId && existing.socketId !== socket.id) io.sockets.sockets.get(existing.socketId)?.disconnect(true);
      bindPlayer(room, existing.id);
      room.resume(existing, socket.id);
      ack({ ok: true, playerId: existing.id, status: existing.status, isHost: room.isHost(existing.id), room: room.toPublic() });
    });

    function bindPlayer(room: Room, playerId: string) {
      data.role = 'player';
      data.code = room.code;
      data.playerId = playerId;
      void socket.join([roomChannel(room.code), playerChannel(room.code, playerId)]);
    }

    on('player:controller', ControllerSchema, (p, ack) => {
      const m = asPlayer(ack);
      if (!m) return;
      m.room.setController(m.playerId, p);
      result(ack, null);
    });

    on('player:leave', null, (_p, ack) => {
      const m = asPlayer(ack);
      if (!m) return;
      m.room.leave(m.playerId);
      void socket.leave(roomChannel(m.room.code));
      data.playerId = undefined;
      result(ack, null);
    });

    // ------------------------------------------------------------------ Host
    on('host:approve', PlayerIdSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.approve(p.playerId));
    });
    on('host:decline', PlayerIdSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.decline(p.playerId));
    });
    on('host:remove', PlayerIdSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) {
        const target = r.players.get(p.playerId);
        const sid = target?.socketId;
        result(ack, r.remove(p.playerId));
        if (sid) io.sockets.sockets.get(sid)?.leave(roomChannel(r.code));
      }
    });
    on('host:transfer', PlayerIdSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.transferHost(p.playerId));
    });
    on('host:lock', z.object({ locked: z.boolean() }), (p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.setLocked(p.locked);
        result(ack, null);
      }
    });
    on('host:character', CharacterSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.setCharacter(p.characterId));
    });
    on(
      'host:preview',
      CharacterSchema.extend({ kind: z.enum(['select', 'voice', 'reaction']).default('select'), score: z.number().int().min(0).max(999).optional() }),
      (p, ack) => {
        const r = asHost(ack);
        if (r) {
          r.preview(p.characterId, p.kind, p.score);
          result(ack, null);
        }
      },
    );
    on('host:settings', SettingsPatchSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.patchSettings(p));
    });
    on('host:audio', AudioPatchSchema, (p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.patchAudio(p);
        result(ack, null);
      }
    });
    on('host:start', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.start());
    });
    on('host:rematch', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.rematch());
    });
    on('host:restart', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.restart());
    });
    on('host:toLobby', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.toLobby();
        result(ack, null);
      }
    });
    on('host:resetScores', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.resetScores();
        result(ack, null);
      }
    });
    on('host:pause', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.pauseGame();
        result(ack, null);
      }
    });
    on('host:resume', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.resumeGame();
        result(ack, null);
      }
    });
    on('host:skip', PlayerIdSchema.partial(), (p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.skip(p.playerId));
    });
    on('host:addBot', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) result(ack, r.addBot());
    });
    on('host:endSession', null, (_p, ack) => {
      const r = asHost(ack);
      if (r) {
        r.endSession();
        result(ack, null);
      }
    });

    // ------------------------------------------------------------------ Turn
    on('turn:impact', ImpactSchema, (p, ack) => {
      const m = asPlayer(ack);
      if (!m) return;
      if (p.detectionMs !== undefined) metrics.detection.push(p.detectionMs);
      result(ack, m.room.impact(m.playerId, p.attemptId, p.peakAcc, p.peakAt));
    });
    on(
      'turn:submit',
      SubmitMotionSchema,
      (p, ack) => {
        const m = asPlayer(ack);
        if (!m) return;
        result(ack, m.room.submit(m.playerId, 'motion', p));
      },
      true,
    );
    on(
      'turn:submitTouch',
      SubmitTouchSchema,
      (p, ack) => {
        const m = asPlayer(ack);
        if (!m) return;
        result(ack, m.room.submit(m.playerId, 'touch', p));
      },
      true,
    );

    // ------------------------------------------------------------------ Clock sync + metrics
    on('ping', PingSchema, (p, ack) => ack({ ok: true, t: p.t, server: Date.now() }));
    on('latency', LatencySchema, (p, ack) => {
      metrics[p.kind].push(p.ms);
      ack({ ok: true });
    });

    socket.on('disconnect', () => {
      const room = currentRoom();
      room?.disconnect(socket.id);
    });
  });
}
