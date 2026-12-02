import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { PostgresComptoirStore } from '../src/postgres-store';

const connectionString = process.env.COMPTOIR_TEST_DATABASE_URL;
const suite = connectionString ? describe : describe.skip;

suite('PostgreSQL comptoir persistence', () => {
  const setupPool = new Pool({ connectionString });
  const firstPool = new Pool({ connectionString });
  const secondPool = new Pool({ connectionString });
  const firstApp = buildApp({ store: new PostgresComptoirStore(firstPool), logger: false });
  const secondApp = buildApp({ store: new PostgresComptoirStore(secondPool), logger: false });

  beforeAll(async () => {
    await setupPool.query(`
      DO $$ BEGIN
        CREATE ROLE cuesync_app;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `);
    const table = await setupPool.query<{ relation: string | null }>(
      `SELECT to_regclass('public.comptoir_state') AS relation`,
    );
    if (!table.rows[0]?.relation) {
      const migration = await readFile(
        new URL('../../../infra/db/migrations/002_comptoir_state.sql', import.meta.url),
        'utf8',
      );
      await setupPool.query(migration);
    }
    await setupPool.query(
      `UPDATE comptoir_state
       SET state = '{"accounts":[],"sessions":[],"book":{"players":[],"venues":[],"tables":[],"txs":[],"loyalty":[],"shifts":[],"tournaments":[],"matches":[],"scores":[]}}'::jsonb
       WHERE id = 1`,
    );
  });

  afterAll(async () => {
    await Promise.all([firstApp.close(), secondApp.close()]);
    await setupPool.end();
  });

  it('serializes competing account creation and shares committed state between replicas', async () => {
    const payload = { phone: '677900001', password: 'motdepasse' };
    const [first, second] = await Promise.all([
      firstApp.inject({ method: 'POST', url: '/comptes', payload }),
      secondApp.inject({ method: 'POST', url: '/comptes', payload }),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([201, 409]);
    const session = await secondApp.inject({ method: 'POST', url: '/sessions', payload });
    expect(session.statusCode).toBe(200);
  });
});
