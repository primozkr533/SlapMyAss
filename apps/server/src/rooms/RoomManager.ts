import { randomInt } from 'node:crypto';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '@sma/shared';
import type { Store } from '../persistence/store.js';
import { Room, type RoomTransport } from './Room.js';

/**
 * Owns all rooms of this process. Rooms are fully isolated objects: they share no state.
 * For horizontal scaling, rooms are partitioned by code (sticky routing) - see docs/ARCHITECTURE.md.
 */
export class RoomManager {
  private rooms = new Map<string, Room>();
  private sweeper: NodeJS.Timeout;

  constructor(
    private readonly store: Store,
    private readonly opts: { maxRooms: number; idleMs: number; timingScale?: number; hostGraceMs?: number },
  ) {
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  generateCode(): string {
    for (let attempt = 0; attempt < 1000; attempt++) {
      let c = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) c += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
      if (!this.rooms.has(c)) return c;
    }
    throw new Error('could not allocate a room code');
  }

  create(tvToken: string, joinBase: string, transportFor: (code: string) => RoomTransport, demo = false): Room | null {
    if (this.rooms.size >= this.opts.maxRooms) {
      this.sweep(true);
      if (this.rooms.size >= this.opts.maxRooms) return null;
    }
    const code = this.generateCode();
    const room = new Room(code, tvToken, joinBase, transportFor(code), this.store, { demo, timingScale: this.opts.timingScale, hostGraceMs: this.opts.hostGraceMs });
    this.rooms.set(code, room);
    void this.store.roomCreated(room.id, code).catch((e: unknown) => console.error('persist room failed', e));
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  delete(code: string): void {
    const r = this.rooms.get(code);
    r?.dispose();
    this.rooms.delete(code);
  }

  get size(): number {
    return this.rooms.size;
  }

  all(): Room[] {
    return [...this.rooms.values()];
  }

  /** Removes idle rooms (no TV and no connected humans for `idleMs`, or ended sessions). */
  sweep(aggressive = false): void {
    const now = Date.now();
    const idle = aggressive ? this.opts.idleMs / 4 : this.opts.idleMs;
    for (const [code, r] of this.rooms) {
      const anyone = r.tvConnected || [...r.players.values()].some((p) => p.connected && !p.isBot);
      if ((r.sessionEnded && now - r.lastActivity > 60_000) || (!anyone && now - r.lastActivity > idle)) {
        r.dispose();
        this.rooms.delete(code);
        void this.store.roomClosed(r.id).catch(() => {});
      }
    }
  }

  stop(): void {
    clearInterval(this.sweeper);
    for (const r of this.rooms.values()) r.dispose();
  }
}
