import { MemoryLeaderboardStore } from '../src/memory-store';
import { storeContract } from './store.contract';

storeContract('MemoryLeaderboardStore', async () => {
  const store = new MemoryLeaderboardStore();
  return { store, cleanup: async () => {}, close: () => store.close() };
});
