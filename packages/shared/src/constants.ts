export const MAX_PLAYERS = 10;
export const MIN_PLAYERS = 1;
export const ROOM_CODE_LENGTH = 6;
/** Unambiguous alphabet: no 0/O, 1/I/L. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const NICKNAME_MIN = 1;
export const NICKNAME_MAX = 14;
export const SCORE_MIN = 0;
export const SCORE_MAX = 999;

/** Timings of a turn, in milliseconds. */
export const TURN_TIMING = {
  announceMs: 2200,
  countdownMs: 3000,
  resultMs: 5200,
  /** Grace for a player who disconnects during their turn before host may skip / auto-skip. */
  reconnectGraceMs: 20000,
  /** Host disconnect grace before host privileges move to another player. */
  hostGraceMs: 30000,
  /** Accepted lead (ms) for a gesture that starts marginally before GO because of clock skew. */
  falseStartToleranceMs: 120,
  /** Cooldown after an accepted attempt before the controller can arm again. */
  cooldownMs: 1200,
} as const;

export const ATTEMPT_OPTIONS = [1, 3, 5, 10] as const;
export const TURN_SECONDS_OPTIONS = [8, 12, 20, 30] as const;
export const ROUND_OPTIONS = [3, 5, 7] as const;

export const AVATARS = [
  'bolt', 'crown', 'flame', 'star', 'heart', 'dice',
  'rocket', 'cherry', 'diamond', 'moon', 'cactus', 'disco',
] as const;
export type AvatarId = (typeof AVATARS)[number];

export const LANGUAGES = ['en', 'sl', 'it'] as const;
export type Language = (typeof LANGUAGES)[number];
