import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const handle = await createApp(config);
await handle.app.listen({ port: config.port, host: config.host });
handle.app.log.info(`SLAP MY ASS server listening on ${config.port} (store: ${handle.store.kind})`);

const shutdown = async (sig: string) => {
  handle.app.log.info(`${sig} received, shutting down`);
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
