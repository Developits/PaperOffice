import path from 'node:path';
import { createPool } from '../../src/repositories/db.js';
import { applyMigrations } from '../../src/repositories/migrations.js';
import type { Pool } from 'pg';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL is required for integration tests');

export const databaseUrl: string = url;

export async function migratedPool(): Promise<Pool> {
  const pool = createPool(databaseUrl, 5);
  await applyMigrations(pool, path.resolve('migrations'));
  return pool;
}

export async function resetDomainData(pool: Pool): Promise<void> {
  await pool.query(`
    DO $$
    DECLARE t text;
    BEGIN
      FOR t IN SELECT tablename FROM pg_tables
               WHERE schemaname='public' AND tablename <> 'schema_migrations'
      LOOP
        EXECUTE 'TRUNCATE TABLE public.' || quote_ident(t) || ' CASCADE';
      END LOOP;
    END $$
  `);
}
