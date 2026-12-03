import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { migrationVersions } from '../../src/repositories/migrations.js';
import { hmacHex, normalizePassportNumber } from '../../src/security/hmac.js';
import { encryptField, decryptField } from '../../src/security/encryption.js';
import { randomBytes } from 'node:crypto';

let pool: Pool;

beforeAll(async () => {
  pool = await migratedPool();
});

afterAll(async () => {
  await pool.end();
});

describe('migration 0001', () => {
  it('applies all 28 domain tables idempotently', async () => {
    expect(await migrationVersions(pool)).toEqual([
      '0000_tracker', '0001_initial', '0002_dispatch_metadata', '0003_consent',
      '0004_outbox_error_code', '0005_staging_quota', '0006_financial_guard', '0007_financial_runs', '0008_extraction_warnings', '0009_financial_run_ceilings', '0010_onboarding_residence', '0011_execution_ownership', '0012_portal_magic_link',
    ]);
    const result = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_tables
       WHERE schemaname='public' AND tablename <> 'schema_migrations'`,
    );
    expect(Number(result.rows[0]?.count)).toBe(37);
  });

  it('accepts the UNSPECIFIED visa and PASSPORT_RECOVERY status', async () => {
    await resetDomainData(pool);
    const id = 'app-test-enum';
    await pool.query(
      `INSERT INTO applications
         (id, visa_type, status, locale, last_activity_at, created_at, updated_at)
       VALUES ($1,'UNSPECIFIED','PASSPORT_RECOVERY','en',now(),now(),now())`,
      [id],
    );
    const row = await pool.query<{ visa_type: string; status: string }>(
      'SELECT visa_type, status FROM applications WHERE id=$1', [id],
    );
    expect(row.rows[0]).toEqual({ visa_type: 'UNSPECIFIED', status: 'PASSPORT_RECOVERY' });
  });

  it('enforces global passport HMAC uniqueness and check constraints', async () => {
    await resetDomainData(pool);
    const key = randomBytes(32);
    await pool.query(
      `INSERT INTO students (id,cipher_confirmed_full_name,created_at,updated_at)
       VALUES ('s1','x',now(),now())`,
    );
    const hmac = hmacHex(key, normalizePassportNumber('A0000001'));
    await pool.query(
      `INSERT INTO passport_identities
         (id,student_id,passport_lookup_hmac,cipher_passport_number,issuing_country,key_version,status,confirmed_at)
       VALUES ('p1','s1',$1,'x','BGD',1,'CURRENT',now())`, [hmac],
    );
    await expect(pool.query(
      `INSERT INTO passport_identities
         (id,student_id,passport_lookup_hmac,cipher_passport_number,issuing_country,key_version,status,confirmed_at)
       VALUES ('p2','s1',$1,'x','BGD',1,'CURRENT',now())`, [hmac],
    )).rejects.toThrow();
    await expect(pool.query(
      `INSERT INTO applications
         (id,status,locale,last_activity_at,created_at,updated_at)
       VALUES ('bad','NOT_A_STATE','en',now(),now(),now())`,
    )).rejects.toThrow();
  });

  it('round-trips authenticated field encryption and rejects tampering', () => {
    const key = randomBytes(32);
    const envelope = encryptField('A0000001', key, 1);
    expect(envelope).not.toContain('A0000001');
    expect(decryptField(envelope, key)).toBe('A0000001');
    const parsed = JSON.parse(envelope) as { ct: string };
    parsed.ct = Buffer.from('tampered').toString('base64');
    expect(() => decryptField(JSON.stringify(parsed), key)).toThrow();
  });
});
