import { z } from 'zod';
import { AVATARS, ATTEMPT_OPTIONS, LANGUAGES, NICKNAME_MAX, ROUND_OPTIONS, TURN_SECONDS_OPTIONS } from './constants.js';
import type { CharacterId, RoomPublic } from './types.js';

/**
 * Socket.IO protocol.
 *
 * Every client -> server payload is validated with the zod schemas below.
 * Server -> client payloads are plain typed objects.
 */

const avatar = z.enum(AVATARS);
const characterId = z.enum(['luna', 'valentina', 'kira']);
const roomCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/);
const token = z.string().min(16).max(128);

export const TvCreateSchema = z.object({
  tvToken: token.optional(),
  code: roomCode.optional(),
  language: z.enum(LANGUAGES).optional(),
  demo: z.boolean().optional(),
  /** Origin the TV was opened on; used to build the QR join URL when PUBLIC_URL is not set. */
  origin: z.string().url().max(200).optional(),
});

export const JoinSchema = z.object({
  code: roomCode,
  nickname: z.string().min(1).max(40),
  avatar,
  sessionToken: token.optional(),
  /** Player accepted the adults-only notice. */
  ageConfirmed: z.literal(true),
});

export const ResumeSchema = z.object({ code: roomCode, sessionToken: token });

export const PlayerIdSchema = z.object({ playerId: z.string().min(1).max(64) });

export const SettingsPatchSchema = z
  .object({
    mode: z.enum(['classic', 'tournament', 'precision', 'party']),
    attempts: z.number().int().refine((n) => (ATTEMPT_OPTIONS as readonly number[]).includes(n)),
    turnSeconds: z.number().int().refine((n) => (TURN_SECONDS_OPTIONS as readonly number[]).includes(n)),
    rankBy: z.enum(['best', 'total']),
    rounds: z.number().int().refine((n) => (ROUND_OPTIONS as readonly number[]).includes(n)),
    precisionDifficulty: z.enum(['easy', 'normal', 'hard']),
    allowTouchCompetitive: z.boolean(),
    language: z.enum(LANGUAGES),
  })
  .partial();

export const AudioPatchSchema = z
  .object({
    master: z.number().min(0).max(1),
    music: z.number().min(0).max(1),
    sfx: z.number().min(0).max(1),
    voice: z.number().min(0).max(1),
    musicOn: z.boolean(),
    voiceOn: z.boolean(),
  })
  .partial();

export const CharacterSchema = z.object({ characterId });

export const ControllerSchema = z.object({
  controller: z.enum(['motion', 'touch', 'sim']),
  calibrated: z.boolean(),
  /** Bounded device sensitivity factor from calibration. Server clamps again. */
  sensitivity: z.number().min(0.5).max(2).optional(),
  /** Shape profile of the practice gesture used by the consistency component. */
  practice: z
    .object({
      durationMs: z.number().min(0).max(5000),
      timeToPeakMs: z.number().min(0).max(5000),
      decelRatio: z.number().min(0).max(10),
    })
    .optional(),
});

const num = z.number().finite().nullable();
/** Compact sample tuple: [tMs, ax, ay, az, gx, gy, gz, ra, rb, rg] */
export const SampleTupleSchema = z.tuple([z.number().finite(), num, num, num, num, num, num, num, num, num]);

export const ImpactSchema = z.object({
  attemptId: z.string().min(1).max(64),
  peakAcc: z.number().min(0).max(400),
  /** Acceleration peak time mapped to the server clock (latency measurement only). */
  peakAt: z.number().finite().optional(),
  /** Phone-side detection latency (peak -> impact event), ms. */
  detectionMs: z.number().min(0).max(5000).optional(),
});

export const LatencySchema = z.object({
  kind: z.enum(['tvRender', 'tvAudio', 'peakToTvRender', 'rtt']),
  ms: z.number().min(-5000).max(60000),
});

export const SubmitMotionSchema = z.object({
  attemptId: z.string().min(1).max(64),
  /** Client clock (performance.now based, ms) -> server clock offset estimate. */
  clockOffsetMs: z.number().finite(),
  /** Timestamp (client ms, same clock as samples) of the GO signal as seen by the client. */
  clientGoAt: z.number().finite(),
  samples: z.array(SampleTupleSchema).min(8).max(600),
});

export const SubmitTouchSchema = z.object({
  attemptId: z.string().min(1).max(64),
  clockOffsetMs: z.number().finite(),
  clientGoAt: z.number().finite(),
  /** [tMs, x, y] in CSS px, normalised by viewport on the server side. */
  points: z.array(z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])).min(3).max(400),
  viewport: z.tuple([z.number().min(100).max(5000), z.number().min(100).max(5000)]),
});

export const PingSchema = z.object({ t: z.number().finite() });

export type TvCreatePayload = z.infer<typeof TvCreateSchema>;
export type JoinPayload = z.infer<typeof JoinSchema>;
export type ResumePayload = z.infer<typeof ResumeSchema>;
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;
export type AudioPatch = z.infer<typeof AudioPatchSchema>;
export type ControllerPayload = z.infer<typeof ControllerSchema>;
export type SampleTuple = z.infer<typeof SampleTupleSchema>;
export type SubmitMotionPayload = z.infer<typeof SubmitMotionSchema>;
export type SubmitTouchPayload = z.infer<typeof SubmitTouchSchema>;

export type Ack<T = object> = (res: ({ ok: true } & T) | { ok: false; error: ErrorCode }) => void;

export type ErrorCode =
  | 'invalid_payload'
  | 'room_not_found'
  | 'room_full'
  | 'room_locked'
  | 'not_host'
  | 'not_member'
  | 'not_your_turn'
  | 'stale_attempt'
  | 'attempt_used'
  | 'window_closed'
  | 'false_start'
  | 'invalid_gesture'
  | 'rate_limited'
  | 'nickname_taken'
  | 'bad_state'
  | 'declined'
  | 'session_ended';

/** Reasons the motion engine or server can reject a gesture. */
export type RejectReason =
  | 'too_weak'
  | 'shake'
  | 'repetitive'
  | 'handling'
  | 'rotation_only'
  | 'too_long'
  | 'false_start'
  | 'sensor_gap'
  | 'insufficient_data';

export interface AttemptRejected {
  attemptId: string;
  reason: RejectReason | ErrorCode;
  /** True when the player may retry within the same window. */
  retry: boolean;
}

export interface JoinResult {
  playerId: string;
  sessionToken: string;
  status: 'pending' | 'active';
  isHost: boolean;
}

export interface ImpactBroadcast {
  attemptId: string;
  playerId: string;
  /** 0..1 rough intensity preview, used only for the instant animation. */
  intensity: number;
  at: number;
}

export interface ServerToClient {
  'room:state': (room: RoomPublic) => void;
  'room:closed': (p: { reason: 'ended' | 'expired' }) => void;
  'player:approved': () => void;
  'player:declined': () => void;
  'player:removed': () => void;
  'host:request': (p: { playerId: string; nickname: string; avatar: string }) => void;
  'turn:impact': (p: ImpactBroadcast & { peakAt?: number }) => void;
  sfx: (p: { kind: 'join' | 'approve' | 'start' }) => void;
  'turn:rejected': (p: AttemptRejected) => void;
  'tv:joined': (p: { code: string; tvToken: string }) => void;
  'tv:preview': (p: { characterId: CharacterId; kind: 'select' | 'voice' | 'reaction'; score?: number }) => void;
  pong: (p: { t: number; server: number }) => void;
}

export const CLIENT_EVENTS = [
  'tv:create',
  'player:join',
  'player:resume',
  'player:controller',
  'player:leave',
  'host:approve',
  'host:decline',
  'host:remove',
  'host:lock',
  'host:character',
  'host:preview',
  'host:settings',
  'host:audio',
  'host:start',
  'host:pause',
  'host:resume',
  'host:skip',
  'host:restart',
  'host:rematch',
  'host:resetScores',
  'host:transfer',
  'host:endSession',
  'host:toLobby',
  'host:addBot',
  'turn:ready',
  'turn:impact',
  'turn:submit',
  'turn:submitTouch',
  'ping',
  'latency',
] as const;
export type ClientEvent = (typeof CLIENT_EVENTS)[number];

export const NICKNAME_LIMIT = NICKNAME_MAX;
