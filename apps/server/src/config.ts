/** Runtime configuration from environment variables (see .env.example). */
const int = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(v.toLowerCase()));

export interface Config {
  port: number;
  host: string;
  publicUrl: string | null;
  databaseUrl: string | null;
  migrateOnStart: boolean;
  staticDir: string | null;
  maxRooms: number;
  roomIdleMs: number;
  trustProxy: boolean;
  corsOrigin: string | boolean;
  diagnosticRecording: boolean;
  recordingsDir: string;
  logLevel: string;
  httpsKey: string | null;
  httpsCert: string | null;
  /** Multiplies the presentation timings of a turn (tests / load tests use < 1). */
  timingScale: number;
  hostGraceMs: number;
  /** Per-IP limits. Many phones share one public IP behind venue Wi-Fi, so these are generous. */
  joinsPerMinute: number;
  roomsPerMinute: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: int(env.PORT, 3000),
    host: env.HOST ?? '0.0.0.0',
    publicUrl: env.PUBLIC_URL?.replace(/\/$/, '') || null,
    databaseUrl: env.DATABASE_URL || null,
    migrateOnStart: bool(env.MIGRATE_ON_START, true),
    staticDir: env.STATIC_DIR ?? null,
    maxRooms: int(env.MAX_ROOMS, 500),
    roomIdleMs: int(env.ROOM_IDLE_MINUTES, 30) * 60_000,
    trustProxy: bool(env.TRUST_PROXY, true),
    corsOrigin: env.CORS_ORIGIN ? env.CORS_ORIGIN : true,
    diagnosticRecording: bool(env.DIAGNOSTIC_RECORDING, false),
    recordingsDir: env.RECORDINGS_DIR ?? './recordings',
    logLevel: env.LOG_LEVEL ?? 'info',
    httpsKey: env.HTTPS_KEY_FILE ?? null,
    httpsCert: env.HTTPS_CERT_FILE ?? null,
    timingScale: Math.max(0.01, Math.min(5, Number(env.GAME_TIMING_SCALE ?? 1) || 1)),
    hostGraceMs: int(env.HOST_GRACE_MS, 30_000),
    joinsPerMinute: int(env.JOINS_PER_MINUTE, 120),
    roomsPerMinute: int(env.ROOMS_PER_MINUTE, 30),
  };
}
