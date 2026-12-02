import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool } from 'pg';

const connectionString = process.env.MIGRATIONS_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) throw new Error('MIGRATIONS_DATABASE_URL or DATABASE_URL must be set.');
const password = process.env.MIGRATIONS_DATABASE_PASSWORD ?? process.env.DATABASE_PASSWORD;

const directory = process.env.MIGRATIONS_DIR ?? join(process.cwd(), 'infra', 'db', 'migrations');
const pool = new Pool({ connectionString, ...(password ? { password } : {}), max: 1 });
const client = await pool.connect();
let locked = false;

try {
  await client.query('SELECT pg_advisory_lock(756783201)');
  locked = true;
  await client.query(`
    CREATE TABLE IF NOT EXISTS cuesync_schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  for (const name of files) {
    const alreadyApplied = await client.query('SELECT 1 FROM cuesync_schema_migrations WHERE name = $1', [
      name,
    ]);
    if (alreadyApplied.rowCount) continue;

    try {
      await client.query('BEGIN');
      await client.query(await readFile(join(directory, name), 'utf8'));
      await client.query('INSERT INTO cuesync_schema_migrations (name) VALUES ($1)', [name]);
      await client.query('COMMIT');
      console.info(`Applied migration ${name}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
} finally {
  if (locked) await client.query('SELECT pg_advisory_unlock(756783201)');
  client.release();
  await pool.end();
}
