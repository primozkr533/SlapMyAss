import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { z } from 'zod';
import type { Config } from './config.js';
import { metricsSnapshot } from './metrics.js';
import { PgStore } from './persistence/pgStore.js';
import { MemoryStore, type Store } from './persistence/store.js';
import { RoomManager } from './rooms/RoomManager.js';
import { attachSocketHandlers } from './socket.js';
import { KeyedLimiter } from './rateLimit.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface AppHandle {
  app: FastifyInstance;
  io: Server;
  rooms: RoomManager;
  store: Store;
  close(): Promise<void>;
}

function findStaticDir(config: Config): string | null {
  const candidates = [config.staticDir, path.resolve(here, '../../web/dist'), path.resolve(here, '../web'), path.resolve(process.cwd(), 'apps/web/dist')].filter(
    (x): x is string => !!x,
  );
  return candidates.find((c) => existsSync(path.join(c, 'index.html'))) ?? null;
}

export async function createApp(config: Config): Promise<AppHandle> {
  const https =
    config.httpsKey && config.httpsCert ? { key: readFileSync(config.httpsKey), cert: readFileSync(config.httpsCert) } : null;
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
    ...(https ? { https } : {}),
  }) as unknown as FastifyInstance;

  let store: Store = new MemoryStore();
  if (config.databaseUrl) {
    const pgStore = new PgStore(config.databaseUrl);
    if (config.migrateOnStart) {
      const folder = [path.resolve(here, '../drizzle'), path.resolve(here, '../../drizzle'), path.resolve(process.cwd(), 'apps/server/drizzle')].find((f) =>
        existsSync(path.join(f, 'meta')),
      );
      if (folder) await pgStore.migrate(folder);
    }
    store = pgStore;
  }

  const rooms = new RoomManager(store, { maxRooms: config.maxRooms, idleMs: config.roomIdleMs, timingScale: config.timingScale, hostGraceMs: config.hostGraceMs });
  const io = new Server(app.server, {
    cors: { origin: config.corsOrigin },
    pingInterval: 10_000,
    pingTimeout: 8_000,
    maxHttpBufferSize: 256 * 1024,
    connectionStateRecovery: { maxDisconnectionDuration: 2 * 60_000, skipMiddlewares: true },
    transports: ['websocket', 'polling'],
  });
  attachSocketHandlers(io, rooms, config);

  // Security headers. No camera / microphone / geolocation permissions are ever requested.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), accelerometer=(self), gyroscope=(self), magnetometer=()');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    return payload;
  });

  app.get('/api/health', async () => ({ ok: true, rooms: rooms.size, store: store.kind, uptime: process.uptime() }));

  app.get('/api/metrics', async () => {
    const all = rooms.all();
    const mem = process.memoryUsage();
    return {
      rooms: all.length,
      players: all.reduce((a, r) => a + [...r.players.values()].filter((p) => p.connected && !p.isBot).length, 0),
      bots: all.reduce((a, r) => a + [...r.players.values()].filter((p) => p.isBot).length, 0),
      activeGames: all.filter((r) => r.game && !r.game.finished).length,
      sockets: io.engine.clientsCount,
      memoryMB: { rss: Math.round(mem.rss / 1e6), heapUsed: Math.round(mem.heapUsed / 1e6) },
      latencyMs: metricsSnapshot(),
    };
  });

  // Opt-in diagnostic sensor recordings (development / calibration only, explicit consent in the UI).
  const recLimiter = new KeyedLimiter(10, 10 / 60);
  const RecordingSchema = z.object({
    consent: z.literal(true),
    device: z.string().max(200),
    label: z.string().max(60),
    samples: z.array(z.array(z.number().nullable()).max(10)).max(20000),
  });
  app.post('/api/recordings', async (req, reply) => {
    if (!config.diagnosticRecording) return reply.code(404).send({ ok: false, error: 'disabled' });
    if (!recLimiter.take(req.ip)) return reply.code(429).send({ ok: false });
    const parsed = RecordingSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false });
    await mkdir(config.recordingsDir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${parsed.data.label.replace(/[^a-z0-9_-]/gi, '')}.json`;
    await writeFile(path.join(config.recordingsDir, name), JSON.stringify(parsed.data));
    return { ok: true, file: name };
  });

  const staticDir = findStaticDir(config);
  if (staticDir) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`) && /\.[0-9a-f]{8}\./i.test(path.basename(filePath)))
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else if (/\.(glb|mp3|ogg|webp|png|woff2)$/.test(filePath)) res.header('Cache-Control', 'public, max-age=86400');
        else res.header('Cache-Control', 'no-cache');
      },
    });
    app.get('/*', (req, reply) => {
      const url = req.url.split('?')[0] ?? '/';
      if (url.startsWith('/api/') || url.startsWith('/socket.io/')) return reply.code(404).send();
      // Files are registered individually by @fastify/static (wildcard: false); anything else with an extension is missing.
      if (path.extname(url)) return reply.code(404).send();
      return reply.sendFile('index.html');
    });
  } else {
    app.get('/', async () => ({ ok: true, note: 'Web build not found. Run `pnpm build` or use the Vite dev server.' }));
  }

  return {
    app,
    io,
    rooms,
    store,
    async close() {
      rooms.stop();
      io.close();
      await app.close();
      await store.close();
    },
  };
}
