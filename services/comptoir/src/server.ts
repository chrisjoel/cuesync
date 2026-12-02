import { join } from 'node:path';
import { Pool } from 'pg';
import { buildApp } from './app';
import { PostgresComptoirStore } from './postgres-store';
import { ComptoirStore } from './store';

if (process.env.NODE_ENV === 'production') {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required in production; the local JSON store is development-only.');
    process.exit(1);
  }
  if (!process.env.ORIGIN_SHARED_SECRET) {
    console.error('ORIGIN_SHARED_SECRET is required in production.');
    process.exit(1);
  }
  if (!process.env.WEB_ORIGIN) {
    console.error('WEB_ORIGIN is required in production.');
    process.exit(1);
  }
}

const port = Number(process.env.PORT ?? 8790);
const dataDir = process.env.COMPTOIR_DATA ?? join(process.cwd(), '.dev-data');
const databaseUrl = process.env.DATABASE_URL;
const store = databaseUrl
  ? new PostgresComptoirStore(
      new Pool({
        connectionString: databaseUrl,
        ...(process.env.DATABASE_PASSWORD ? { password: process.env.DATABASE_PASSWORD } : {}),
        max: 8,
      }),
    )
  : new ComptoirStore(join(dataDir, 'comptoir.json'));
await store.load();
const app = buildApp({
  store,
  originSecret: process.env.NODE_ENV === 'production' ? process.env.ORIGIN_SHARED_SECRET : undefined,
  webOrigin: process.env.NODE_ENV === 'production' ? process.env.WEB_ORIGIN : undefined,
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({
  port,
  host: process.env.HOST ?? (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
});
