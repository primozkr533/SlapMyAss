import type { AttemptRecord, GameSettings, GameStats } from '@sma/shared';

export interface FinishedGame {
  id: string;
  roomId: string;
  mode: string;
  characterId: string;
  settings: GameSettings;
  players: { id: string; nickname: string }[];
  winners: string[];
  stats: GameStats;
  history: AttemptRecord[];
  startedAt: number;
  finishedAt: number;
}

/** Persistence port. The game runs fully in memory; the store only records history. */
export interface Store {
  readonly kind: 'postgres' | 'memory';
  roomCreated(id: string, code: string): Promise<void>;
  roomClosed(id: string): Promise<void>;
  gameFinished(g: FinishedGame): Promise<void>;
  close(): Promise<void>;
}

export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  readonly games: FinishedGame[] = [];
  async roomCreated(): Promise<void> {}
  async roomClosed(): Promise<void> {}
  async gameFinished(g: FinishedGame): Promise<void> {
    this.games.push(g);
    if (this.games.length > 200) this.games.shift();
  }
  async close(): Promise<void> {}
}
