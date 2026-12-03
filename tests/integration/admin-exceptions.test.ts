import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { ensureDefaultOwners, insertApplication } from '../../src/repositories/records.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { withTransaction } from '../../src/repositories/db.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-12-02T10:00:00.000Z';

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });

describe('v4.0 /admin passphrase auth and exceptions API', () => {
  it('enforces passphrase auth, waives mandatory docs to EXEMPT, pauses/resumes & sends fresh link', async () => {
    await resetDomainData(pool);
    await ensureDefaultOwners(pool, { mukter: 'drive-mukter', own: 'drive-own' });

    const appId = 'app:admin-1';
    await withTransaction(pool, async (client) => {
      const contactId = await findOrCreateContact(client, {
        waAddress: '8801700000002', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
      });
      await insertApplication(client, { id: appId, contactId, now });
      await client.query(
        `UPDATE applications SET status='COLLECTING', onboarding_version=3, owner_id='owner:own' WHERE id=$1`,
        [appId],
      );
      await client.query(
        `INSERT INTO requirements (id, application_id, category, mandatory, checklist_revision, required_parts_json, status, active)
         VALUES ('req:waive-1', $1, 'HSC_APOSTILLE', 1, 1, '["SINGLE"]'::jsonb, 'MISSING', 1)`,
        [appId],
      );
    });

    const config = loadConfig({
      DATABASE_URL: process.env['DATABASE_URL']!,
      ADMIN_OPERATIONS_TOKEN: 'super-secret-passphrase',
      CORS_ORIGIN: 'https://upload.example.com',
    });
    const app = createApp({ config, pool, waHmacKey: key, fieldKey: key, adminAllowlist: [], now: () => now });

    expect((await app.request('/api/admin/overview')).status).toBe(403);
    expect((await app.request('/api/admin/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'wrong' }),
    })).status).toBe(401);

    const loginRes = await app.request('/api/admin/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'super-secret-passphrase' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;

    const overviewRes = await app.request('/api/admin/overview', { headers: { cookie } });
    expect(overviewRes.status).toBe(200);

    const waiveRes = await app.request(`/api/admin/applications/${appId}/waive`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: 'https://upload.example.com' },
      body: JSON.stringify({ category: 'HSC_APOSTILLE', reason: 'Pending ministry stamp' }),
    });
    expect(waiveRes.status).toBe(200);

    const reqRow = (await pool.query<{ status: string }>(`SELECT status FROM requirements WHERE id='req:waive-1'`)).rows[0]!;
    expect(reqRow.status).toBe('EXEMPT');

    const appAfterWaive = (await pool.query<{ status: string }>(`SELECT status FROM applications WHERE id=$1`, [appId])).rows[0]!;
    expect(appAfterWaive.status).toBe('AWAITING_FINAL_CONFIRMATION');

    expect((await app.request(`/api/admin/applications/${appId}/pause`, {
      method: 'POST', headers: { cookie, origin: 'https://upload.example.com' },
    })).status).toBe(200);
    expect((await app.request(`/api/admin/applications/${appId}/resume`, {
      method: 'POST', headers: { cookie, origin: 'https://upload.example.com' },
    })).status).toBe(200);
    expect((await app.request(`/api/admin/applications/${appId}/send-link`, {
      method: 'POST', headers: { cookie, origin: 'https://upload.example.com' },
    })).status).toBe(200);
  });
});
