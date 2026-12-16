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
await store.migrate(path.resolve(here, '../../drizzle'));
await store.close();
console.log('migrations applied');
