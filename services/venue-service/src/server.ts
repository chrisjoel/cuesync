import { buildApp } from './app';

const port = Number(process.env.PORT ?? 8083);
const app = buildApp({ originSecret: process.env.ORIGIN_SHARED_SECRET });
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({ port, host: '0.0.0.0' });
