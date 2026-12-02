// Proves the claims made in docs/06-data-and-multitenancy.md against a REAL PostgreSQL engine (PGlite = Postgres in WASM).
// PostGIS is not available in PGlite, so ONLY the geography column/extension are swapped for a plain `point`.
// Everything else (roles, constraints, Row-Level Security policies) is executed exactly as written in 001_init.sql.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';

let db: PGlite;

beforeAll(async () => {
  const raw = readFileSync(new URL('../migrations/001_init.sql', import.meta.url), 'utf8');
  const sql = raw
    .replace(/CREATE EXTENSION IF NOT EXISTS postgis;/, '')
    .replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;.*/, '')
    .replace('geography(Point, 4326)', 'point');
  db = new PGlite();
  await db.exec(sql);
  // Seed as superuser (superusers bypass RLS - that is exactly why the app must NOT be one).
  await db.exec(`
    INSERT INTO tenants(id, name) VALUES ('${A}', 'A'), ('${B}', 'B');
    INSERT INTO venues(tenant_id, name, location, table_count)
      VALUES ('${A}', 'venue-A', '(0,0)', 4), ('${B}', 'venue-B', '(1,1)', 6);
  `);
  await db.exec('SET ROLE cuesync_app'); // from now on: behave like the application
});

describe('Row-Level Security (multi-tenancy enforced by the database)', () => {
  it('fails closed when the tenant was not set', async () => {
    await expect(db.query('SELECT * FROM venues')).rejects.toThrow(/app\.tenant_id/);
  });

  it('only shows the current tenant its own rows', async () => {
    await db.exec(`SELECT set_config('app.tenant_id', '${A}', false)`);
    const { rows } = await db.query<{ name: string }>('SELECT name FROM venues');
    expect(rows).toEqual([{ name: 'venue-A' }]);
  });

  it('rejects writing a row that belongs to another tenant (WITH CHECK)', async () => {
    await expect(
      db.exec(
        `INSERT INTO venues(tenant_id, name, location, table_count) VALUES ('${B}', 'evil', '(2,2)', 1)`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot even touch another tenant's rows (UPDATE matches 0 rows)", async () => {
    const { rows } = await db.query(
      `UPDATE venues SET name = 'hacked' WHERE tenant_id = '${B}' RETURNING id`,
    );
    expect(rows).toHaveLength(0);
  });
});

describe('Integrity rules enforced by constraints, whatever the application does', () => {
  it('refuses to over-consume a ticket', async () => {
    await expect(
      db.exec(`INSERT INTO tickets(tenant_id, venue_id, player_id, kind, purchased, consumed)
               SELECT '${A}', id, gen_random_uuid(), 'time', 30, 31 FROM venues`),
    ).rejects.toThrow(/check constraint/);
  });

  it('refuses to apply the same mutation id twice (idempotency key = primary key)', async () => {
    const id = '33333333-3333-3333-3333-333333333333';
    await db.exec(`INSERT INTO processed_mutations(tenant_id, id, result) VALUES ('${A}', '${id}', '{}')`);
    await expect(
      db.exec(`INSERT INTO processed_mutations(tenant_id, id, result) VALUES ('${A}', '${id}', '{}')`),
    ).rejects.toThrow(/duplicate key/);
  });
});
