import { buildApp } from './app';
import { MemoryLeaderboardStore } from './memory-store';
import { RedisLeaderboardStore } from './redis-store';

const port = Number(process.env.PORT ?? 8084);
const originSecret = process.env.ORIGIN_SHARED_SECRET;
const redisUrl = process.env.REDIS_URL;

if (process.env.NODE_ENV === 'production' && (!originSecret || !redisUrl)) {
  console.error('ORIGIN_SHARED_SECRET and REDIS_URL are required in production');
  process.exit(1);
}

const store = redisUrl ? new RedisLeaderboardStore(redisUrl) : new MemoryLeaderboardStore();
const app = buildApp({ store, originSecret });
app.log.info(
  redisUrl
    ? 'leaderboard store: Redis sorted sets'
    : 'leaderboard store: IN-MEMORY (no REDIS_URL). Fine for local dev; data is lost on restart.',
);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    app.log.info({ signal }, 'shutting down');
    void app
      .close()
      .then(() => store.close())
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  });
}
await app.listen({ port, host: '0.0.0.0' });
