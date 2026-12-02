import { buildApp } from './app';
import { InMemoryTicketStore } from './store';

const port = Number(process.env.PORT ?? 8082);
const originSecret = process.env.ORIGIN_SHARED_SECRET;
if (process.env.NODE_ENV === 'production' && !originSecret) {
  console.error('ORIGIN_SHARED_SECRET is required in production');
  process.exit(1);
}
const app = buildApp({ store: new InMemoryTicketStore(), originSecret });
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({ port, host: '0.0.0.0' });
