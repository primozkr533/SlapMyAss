import { integer, jsonb, pgTable, text, timestamp, uuid, index } from 'drizzle-orm/pg-core';

/**
 * Minimal retention by design: rooms, finished games and per-attempt arcade results.
 * No raw motion data, no IP addresses, no session tokens are stored.
 * Nicknames are stored only as part of the game result (needed for "session history").
 */
export const rooms = pgTable('rooms', {
  id: uuid('id').primaryKey(),
  code: text('code').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
});

export const games = pgTable(
  'games',
  {
    id: uuid('id').primaryKey(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull(),
    characterId: text('character_id').notNull(),
    settings: jsonb('settings').notNull(),
    playerCount: integer('player_count').notNull(),
    winners: jsonb('winners').notNull().$type<string[]>(),
    stats: jsonb('stats').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('games_room_idx').on(t.roomId)],
);

export const attempts = pgTable(
  'attempts',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    nickname: text('nickname').notNull(),
    round: integer('round').notNull(),
    score: integer('score'),
    category: text('category'),
    outcome: text('outcome').notNull(),
    controller: text('controller').notNull(),
    components: jsonb('components'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('attempts_game_idx').on(t.gameId)],
);
