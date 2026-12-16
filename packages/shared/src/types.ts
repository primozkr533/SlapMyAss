import type { AvatarId, Language } from './constants.js';
import type { ScoreCategoryId } from './categories.js';

export type CharacterId = 'luna' | 'valentina' | 'kira';
export const CHARACTER_IDS: readonly CharacterId[] = ['luna', 'valentina', 'kira'];

export type GameMode = 'classic' | 'tournament' | 'precision' | 'party';
export const GAME_MODES: readonly GameMode[] = ['classic', 'tournament', 'precision', 'party'];

/** How a player produces attempts. `sim` = simulated motion (demo bots / test harness). */
export type ControllerKind = 'motion' | 'touch' | 'sim';

export type PlayerStatus = 'pending' | 'active';

export interface PlayerPublic {
  id: string;
  nickname: string;
  avatar: AvatarId;
  status: PlayerStatus;
  isHost: boolean;
  isBot: boolean;
  connected: boolean;
  controller: ControllerKind | null;
  calibrated: boolean;
  joinedAt: number;
}

export type PrecisionDifficulty = 'easy' | 'normal' | 'hard';
export type RankBy = 'best' | 'total';

export interface AudioSettings {
  master: number; // 0..1
  music: number;
  sfx: number;
  voice: number;
  musicOn: boolean;
  voiceOn: boolean;
}

export interface GameSettings {
  mode: GameMode;
  attempts: number; // classic attempts per player
  turnSeconds: number;
  rankBy: RankBy; // classic ranking
  rounds: number; // precision + party rounds
  precisionDifficulty: PrecisionDifficulty;
  allowTouchCompetitive: boolean;
  language: Language;
  audio: AudioSettings;
}

export const DEFAULT_SETTINGS: GameSettings = {
  mode: 'classic',
  attempts: 3,
  turnSeconds: 12,
  rankBy: 'best',
  rounds: 3,
  precisionDifficulty: 'normal',
  allowTouchCompetitive: true,
  language: 'en',
  audio: { master: 0.9, music: 0.45, sfx: 0.9, voice: 1, musicOn: true, voiceOn: true },
};

export interface ScoreComponents {
  acceleration: number;
  timing: number;
  smoothness: number;
  deceleration: number;
  consistency: number;
}

export type PartyChallengeId =
  | 'closest'
  | 'beatPrevious'
  | 'repeatPrevious'
  | 'stayBelow'
  | 'between'
  | 'rhythm'
  | 'bestOfTwo'
  | 'consistent'
  | 'double'
  | 'mystery';

export interface Challenge {
  id: PartyChallengeId | 'precision';
  /** Target score (closest / precision / mystery). Hidden from clients while `hidden`. */
  target?: number;
  hidden?: boolean;
  low?: number;
  high?: number;
  attemptsPerPlayer: number;
  multiplier: number;
  /** For rhythm: ms after GO on which the swing should peak. */
  beatMs?: number;
}

export interface AttemptRecord {
  attemptId: string;
  playerId: string;
  round: number;
  attemptNumber: number;
  /** null => no valid gesture / skipped. */
  score: number | null;
  category: ScoreCategoryId | null;
  components: ScoreComponents | null;
  outcome: 'scored' | 'missed' | 'skipped' | 'disqualified';
  controller: ControllerKind;
  tieBreak: boolean;
  /** Mode-specific value: diff from target, challenge points, etc. */
  detail?: { diff?: number; points?: number; success?: boolean; reactionMs?: number };
  isPersonalBest: boolean;
  isRoomRecord: boolean;
  at: number;
}

export type TurnStage = 'announce' | 'countdown' | 'go' | 'resolving' | 'result';

export interface TurnPublic {
  playerId: string;
  attemptId: string;
  round: number;
  attemptNumber: number;
  attemptsThisTurn: number;
  tieBreak: boolean;
  stage: TurnStage;
  stageStartedAt: number;
  goAt: number;
  deadline: number;
  challenge: Challenge | null;
  /** Set while the active player is disconnected during their turn. */
  waitingForReconnectUntil: number | null;
  lastResult: AttemptRecord | null;
}

export interface LeaderboardEntry {
  playerId: string;
  nickname: string;
  avatar: AvatarId;
  rank: number;
  best: number | null;
  latest: number | null;
  total: number;
  attempts: number;
  points: number;
  /** Precision: accumulated absolute difference (lower is better). */
  diffTotal: number;
  eliminated: boolean;
  eliminatedRound: number | null;
  unranked: boolean;
  controller: ControllerKind | null;
}

export type GamePhase = 'intro' | 'playing' | 'roundSummary' | 'finished';

export interface GameEvent {
  kind:
    | 'personalBest'
    | 'roomRecord'
    | 'over900'
    | 'legendary'
    | 'perfect'
    | 'eliminated'
    | 'tieBreak'
    | 'roundStart'
    | 'winner';
  playerIds: string[];
  value?: number;
  round?: number;
  at: number;
}

export interface GameStats {
  attempts: number;
  average: number;
  best: number;
  legendaryCount: number;
  durationMs: number;
}

export interface GamePublic {
  id: string;
  mode: GameMode;
  phase: GamePhase;
  paused: boolean;
  round: number;
  totalRounds: number | null;
  turn: TurnPublic | null;
  queue: string[];
  leaderboard: LeaderboardEntry[];
  events: GameEvent[];
  winnerIds: string[];
  stats: GameStats | null;
  startedAt: number;
  roundChallenge: Challenge | null;
  history: AttemptRecord[];
}

export interface RoomPublic {
  code: string;
  joinUrl: string;
  locked: boolean;
  hostId: string | null;
  players: PlayerPublic[];
  characterId: CharacterId;
  previewCharacterId: CharacterId | null;
  settings: GameSettings;
  game: GamePublic | null;
  record: { score: number; nickname: string } | null;
  tvConnected: boolean;
  serverTime: number;
  sessionEnded: boolean;
}
