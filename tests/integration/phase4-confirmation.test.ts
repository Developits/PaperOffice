import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { withTransaction } from '../../src/repositories/db.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import {
  editReviewConfirmation, openReviewConfirmation, resolveReviewConfirmation,
} from '../../src/conversation/confirmation.js';
import {
  requiredContactFieldsComplete, saveField, storeEstimatedCodiceFiscale,
} from '../../src/conversation/contact-fields.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';

async function setup(): Promise<string> {
  await resetDomainData(pool);
  const contactId = await withTransaction(pool, (client) => findOrCreateContact(client, {
    waAddress: 'wa-confirm', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
  }));
  await pool.query(
    `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
     VALUES ('app-1','COLLECTING','en',$1,$1,$1)`, [now],
  );
  await pool.query(
    `INSERT INTO documents (id,application_id,category,state,created_at,updated_at)
     VALUES ('doc-1','app-1','HSC_CERT','AWAITING_CONFIRMATION',$1,$1)`, [now],
  );
  await pool.query(
    `INSERT INTO extractions (id,document_id,revision,schema_version,status,created_at)
     VALUES ('ext-1','doc-1',1,'extract:v1','VALIDATED',$1)`, [now],
  );
  return contactId;
}

async function open(contactId: string) {
  return openReviewConfirmation(pool, {
    applicationId: 'app-1', documentId: 'doc-1', extractionId: 'ext-1',
    contactId, revision: 1, snapshot: { gpa: '3.75', passport_number: 'A0000001' },
    tokenKey: key, fieldKey: key, now, ttlSeconds: 600,
  });
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await setup(); });

describe('revision-bound confirmations', () => {
  it('invalidates the old token on edit and accepts only the exact revision', async () => {
    const id = (await pool.query<{ id: string }>('SELECT id FROM contacts LIMIT 1')).rows[0]!.id;
    const first = await open(id);
    expect(first.preview['passport_number']).toBe('••••0001');

    const edited = await editReviewConfirmation(pool, {
      confirmationId: first.id, contactId: id, token: first.token,
      edits: { gpa: '3.80' }, tokenKey: key, fieldKey: key, now, ttlSeconds: 600,
    });
    expect(edited?.revision).toBe(2);
    expect(await resolveReviewConfirmation(pool, {
      confirmationId: first.id, contactId: id, token: first.token, tokenKey: key, now,
    })).toBe(false);
    expect(await resolveReviewConfirmation(pool, {
      confirmationId: edited!.id, contactId: id, token: edited!.token, tokenKey: key, now,
    })).toBe(true);

    const jobs = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM sync_jobs WHERE confirmation_id=$1`, [edited!.id],
    );
    expect(jobs.rows[0]?.count).toBe('1');
  });

  it('rejects expired, replayed and wrong-sender confirmations', async () => {
    const id = (await pool.query<{ id: string }>('SELECT id FROM contacts LIMIT 1')).rows[0]!.id;
    const review = await open(id);
    expect(await resolveReviewConfirmation(pool, {
      confirmationId: review.id, contactId: 'other-contact', token: review.token, tokenKey: key, now,
    })).toBe(false);
    expect(await resolveReviewConfirmation(pool, {
      confirmationId: review.id, contactId: id, token: review.token, tokenKey: key,
      now: '2026-11-19T00:00:00.000Z',
    })).toBe(false);
    expect(await resolveReviewConfirmation(pool, {
      confirmationId: review.id, contactId: id, token: review.token, tokenKey: key, now,
    })).toBe(true);
    expect(await resolveReviewConfirmation(pool, {
      confirmationId: review.id, contactId: id, token: review.token, tokenKey: key, now,
    })).toBe(false);
  });
});

describe('post-gate contact fields', () => {
  it('requires all three fields and stores an unverified CF estimate', async () => {
    expect(await requiredContactFieldsComplete(pool, 'app-1')).toBe(false);
    for (const [field, value] of [
      ['mobile_number', '+390000000000'], ['email', 'student@example.invalid'],
      ['present_address', 'Synthetic address'],
    ] as const) {
      await saveField(pool, { applicationId: 'app-1', fieldKey: field, value, fieldKeyBytes: key, now });
    }
    expect(await requiredContactFieldsComplete(pool, 'app-1')).toBe(true);
    await pool.query(`UPDATE applications SET onboarding_version=2,onboarding_step='PROGRAM' WHERE id='app-1'`);
    expect(await requiredContactFieldsComplete(pool, 'app-1')).toBe(false);
    await pool.query(`UPDATE applications SET onboarding_step='READY' WHERE id='app-1'`);
    expect(await requiredContactFieldsComplete(pool, 'app-1')).toBe(true);

    const estimate = await storeEstimatedCodiceFiscale(pool, {
      applicationId: 'app-1', givenName: 'Example', surname: 'Student',
      dateOfBirth: '2000-05-15', sex: 'M', birthplaceCode: 'UNKNOWN_PLACE',
      fieldKeyBytes: key, now,
    });
    expect(estimate).toMatchObject({ code: null, status: 'BLANK' });
    expect(await requiredContactFieldsComplete(pool, 'app-1')).toBe(true);
  });
});
