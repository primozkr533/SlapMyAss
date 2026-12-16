import { io, type Socket } from 'socket.io-client';
import type { ErrorCode } from '@sma/shared';

export type AckResult<T = object> = ({ ok: true } & T) | { ok: false; error: ErrorCode | string };

/** Socket.IO connection to the game server (same origin; Vite proxies in development). */
export function connect(): Socket {
  return io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 400,
    reconnectionDelayMax: 3000,
    timeout: 8000,
  });
}

export function emitAck<T = object>(socket: Socket, event: string, payload?: unknown, timeoutMs = 8000): Promise<AckResult<T>> {
  return new Promise((resolve) => {
    const s = socket.timeout(timeoutMs);
    const cb = (err: unknown, res: AckResult<T>) => resolve(err ? { ok: false, error: 'timeout' } : res);
    if (payload === undefined) s.emit(event, cb);
    else s.emit(event, payload, cb);
  });
}
