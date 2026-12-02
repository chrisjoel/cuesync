import { join } from 'node:path';
import { buildApp } from './app';
import { ComptoirStore } from './store';

if (process.env.NODE_ENV === 'production') {
  console.error(
    'comptoir is a LOCAL book (JSON file, no certified register). It must not run as production.',
  );
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8790);
const dataDir = process.env.COMPTOIR_DATA ?? join(process.cwd(), '.dev-data');
const store = new ComptoirStore(join(dataDir, 'comptoir.json'));
await store.load();
const app = buildApp({ store });
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({ port, host: '127.0.0.1' });
