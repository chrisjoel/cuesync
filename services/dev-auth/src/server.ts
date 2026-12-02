import { join } from 'node:path';
import { buildApp } from './app';
import { loadOrCreateKey } from './keys';
import { UserStore } from './users';

if (process.env.NODE_ENV === 'production') {
  console.error(
    'dev-auth is a LOCAL DEVELOPMENT tool and must never run in production. Use a real OIDC provider.',
  );
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8788);
const issuer = process.env.JWT_ISSUER ?? `http://127.0.0.1:${port}/`;
const audience = process.env.JWT_AUDIENCE ?? 'cuesync-api';
const dataDir = process.env.DEV_AUTH_DATA ?? join(process.cwd(), '.dev-data');

const store = new UserStore(join(dataDir, 'users.json'));
await store.load();
const key = await loadOrCreateKey(join(dataDir, 'keys.json'));

// Staff accounts cannot self-register. Seed one so the venue screen can be used locally.
if (!store.find('staff')) {
  const pw = process.env.DEV_STAFF_PASSWORD ?? 'staff-pass-123';
  await store.create({ username: 'staff', displayName: 'Venue Staff', password: pw, roles: ['venue_staff'] });
}

const app = buildApp({ store, key, issuer, audience });
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({ port, host: '127.0.0.1' }); // localhost only: never expose this service
