import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { startBoss, stopBoss } from '../../src/jobs/boss.js';
import { createPool } from '../../src/repositories/db.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);

afterAll(async () => { await pool.end(); });

describe('pg-boss bootstrap', () => {
  it('starts against PostgreSQL 17 in its own schema without touching domain tables', async () => {
    const boss = await startBoss(config);
    try {
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM information_schema.tables
         WHERE table_schema=$1`, [config.PG_BOSS_SCHEMA],
      );
      expect(Number(result.rows[0]?.count)).toBeGreaterThan(0);
      const domain = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pg_tables
         WHERE schemaname='public' AND tablename <> 'schema_migrations'`,
      );
      expect(Number(domain.rows[0]?.count)).toBe(34);
    } finally {
      await stopBoss(boss);
    }
  });
});
