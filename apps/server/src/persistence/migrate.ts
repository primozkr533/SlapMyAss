import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PgStore } from './pgStore.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const store = new PgStore(url);
// Works both from source (src/persistence) and from the bundle (dist).
const folder = [path.resolve(here, '../drizzle'), path.resolve(here, '../../drizzle'), path.resolve(process.cwd(), 'apps/server/drizzle')].find((f) =>
  existsSync(path.join(f, 'meta', '_journal.json')),
);
if (!folder) {
  console.error('drizzle migrations folder not found');
  process.exit(1);
}
await store.migrate(folder);
await store.close();
console.log('migrations applied');
