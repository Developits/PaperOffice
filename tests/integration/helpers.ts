import { insertInboundDocument } from '../../src/repositories/records.js';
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

// Seeds one STAGED document + part (as a Magic-Link portal upload leaves it), so
// worker-level guards can be tested without the retired WhatsApp media path.
export async function seedStagedDocument(
  pool: Pool,
  input: { applicationId: string; stagingKey: string; now: string; category?: string; mimeType?: string },
): Promise<string> {
  const suffix = Math.random().toString(36).slice(2);
  const documentId = `doc:seed:${suffix}`;
  const contact = await pool.query<{ contact_id: string }>(
    'SELECT contact_id FROM contact_applications WHERE application_id=$1 LIMIT 1', [input.applicationId]);
  const client = await pool.connect();
  try {
    await insertInboundDocument(client, {
      messageId: `portal:seed:${suffix}`, contactId: contact.rows[0]!.contact_id, applicationId: input.applicationId,
      documentId, documentPartId: `part:seed:${suffix}`, category: input.category ?? 'PASSPORT',
      stagingKey: input.stagingKey, byteSize: 1, sha256: '0'.repeat(64),
      mimeType: input.mimeType ?? 'application/pdf', now: input.now,
    });
  } finally { client.release(); }
  return documentId;
}
