import type { Pool, PoolClient } from 'pg';
import { ComptoirStore, type ComptoirState } from './store';

export class PostgresComptoirStore extends ComptoirStore {
  private readonly transactions = new Map<string, PoolClient>();

  constructor(private readonly pool: Pool) {
    super();
  }

  override async beginRequest(requestId: string): Promise<void> {
    if (this.transactions.has(requestId)) throw new Error('Comptoir transaction already exists.');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ state: ComptoirState }>(
        'SELECT state FROM comptoir_state WHERE id = 1 FOR UPDATE',
      );
      if (!rows[0]) throw new Error('Comptoir database state is not initialized; run migrations first.');
      this.importState(rows[0].state);
      this.transactions.set(requestId, client);
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      throw error;
    }
  }

  override async commitRequest(requestId: string): Promise<void> {
    const client = this.transactions.get(requestId);
    if (!client) return;
    try {
      await client.query('UPDATE comptoir_state SET state = $1::jsonb, updated_at = now() WHERE id = 1', [
        JSON.stringify(this.exportState()),
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      this.transactions.delete(requestId);
      client.release();
    }
  }

  override async rollbackRequest(requestId: string): Promise<void> {
    const client = this.transactions.get(requestId);
    if (!client) return;
    this.transactions.delete(requestId);
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }

  override async ready(): Promise<boolean> {
    const result = await this.pool.query('SELECT 1 FROM comptoir_state WHERE id = 1');
    if (!result.rowCount) throw new Error('Comptoir database state is not initialized.');
    return true;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
