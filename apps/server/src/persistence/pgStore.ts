import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { attempts, games, rooms } from './schema.js';
import type { FinishedGame, Store } from './store.js';

export class PgStore implements Store {
  readonly kind = 'postgres' as const;
  private pool: pg.Pool;
  private db: NodePgDatabase;

  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 5 });
    this.db = drizzle(this.pool);
  }

  async migrate(folder: string): Promise<void> {
    await migrate(this.db, { migrationsFolder: folder });
  }

  async roomCreated(id: string, code: string): Promise<void> {
    await this.db.insert(rooms).values({ id, code });
  }

  async roomClosed(id: string): Promise<void> {
    await this.db.update(rooms).set({ closedAt: new Date() }).where(eq(rooms.id, id));
  }

  async gameFinished(g: FinishedGame): Promise<void> {
    const nick = new Map(g.players.map((p) => [p.id, p.nickname]));
    await this.db.transaction(async (tx) => {
      await tx.insert(games).values({
        id: g.id,
        roomId: g.roomId,
        mode: g.mode,
        characterId: g.characterId,
        settings: g.settings,
        playerCount: g.players.length,
        winners: g.winners.map((w) => nick.get(w) ?? '?'),
        stats: g.stats,
        startedAt: new Date(g.startedAt),
        finishedAt: new Date(g.finishedAt),
      });
      if (g.history.length) {
        await tx.insert(attempts).values(
          g.history.map((h) => ({
            id: randomUUID(),
            gameId: g.id,
            nickname: nick.get(h.playerId) ?? '?',
            round: h.round,
            score: h.score,
            category: h.category,
            outcome: h.outcome,
            controller: h.controller,
            components: h.components,
            createdAt: new Date(h.at),
          })),
        );
      }
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
