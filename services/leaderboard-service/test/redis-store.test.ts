import { Redis } from 'ioredis';
import { afterAll } from 'vitest';
import { RedisLeaderboardStore } from '../src/redis-store';
import { storeContract } from './store.contract';

// Runs only when a real Redis is available:  REDIS_URL=redis://127.0.0.1:6379 pnpm test
// (CI provides one as a service container; locally: `docker compose up -d redis`.)
const url = process.env.REDIS_URL;
let raw: Redis | undefined;

storeContract(
  'RedisLeaderboardStore (real Redis)',
  async () => {
    const store = new RedisLeaderboardStore(url!);
    raw = new Redis(url!);
    return {
      store,
      async cleanup(tenants) {
        for (const t of tenants) {
          const keys = await raw!.keys(`cs:{${t}}:*`);
          if (keys.length) await raw!.del(...keys);
        }
      },
      close: () => store.close(),
    };
  },
  !url,
);

afterAll(async () => {
  await raw?.quit();
});
