import { defineSponsorRequirements } from '../src/conversation/contact-fields.js';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createPool, queryOne, withTransaction } from '../src/repositories/db.js';
import { loadKeyFile } from '../src/security/keys.js';
import { decryptField, encryptField } from '../src/security/encryption.js';
import { hmacToken } from '../src/security/hmac.js';
import { approveAssignment } from '../src/repositories/records.js';
import { enqueueJob, requeueJob, resolveUncertainProviderJob } from '../src/repositories/ledger.js';
import { ownerForCode } from '../src/domain/owners.js';
import { CATEGORIES } from '../src/domain/enums.js';
import { sheetHeaderToFieldKey } from '../src/domain/sheet-mapping.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
if (config.ADMIN_OPERATIONS_TOKEN.length === 0) {
  throw new Error('ADMIN_TOKEN_REQUIRED');
}

const [command, arg1, arg2, arg3] = process.argv.slice(2);
const pool = createPool(config.DATABASE_URL, 2);

async function audit(applicationId: string | null, action: string, objectId: string | null, resultCode: string): Promise<void> {
  await pool.query(
    `INSERT INTO audit_events (id, application_id, actor_kind, action, object_id, result_code, event_at)
     VALUES ($1,$2,'STAFF',$3,$4,$5,now())`,
    [`audit:cli:${randomUUID()}`, applicationId, action, objectId, resultCode],
  );
}

try {
  if (command === 'pause' && arg1) {
    await pool.query(
      `UPDATE applications SET paused=1, paused_reason=$2, revision=revision+1, updated_at=now()
       WHERE id=$1`,
      [arg1, arg2 ?? 'STAFF_TAKEOVER'],
    );
    await audit(arg1, 'PAUSED', arg1, 'OK');
    console.log(`paused ${arg1}`);
  } else if (command === 'resume' && arg1) {
    await pool.query(
      `UPDATE applications SET paused=0, paused_reason=NULL, revision=revision+1, updated_at=now()
       WHERE id=$1`,
      [arg1],
    );
    await audit(arg1, 'RESUMED', arg1, 'OK');
    console.log(`resumed ${arg1}`);
  } else if (command === 'retry' && arg1) {
    await withTransaction(pool, async (client) => {
      await requeueJob(client, arg1);
      await client.query(
        `UPDATE sync_jobs SET state='RETRY', next_attempt_at=now(), lease_token=NULL,
           lease_until=NULL, updated_at=now()
         WHERE id=$1 AND state IN ('REVIEW','RETRY')`,
        [arg1],
      );
    });
    await audit(null, 'REQUEUED', arg1, 'OK');
    console.log(`requeued ${arg1}`);
  } else if (command === 'resolve-uncertain-job' && arg1 && arg2) {
    const resolved = await withTransaction(pool, (client) => resolveUncertainProviderJob(client, arg1, arg2));
    if (!resolved) throw new Error('UNCERTAIN_JOB_NOT_FOUND');
    console.log(`resolved uncertain provider marker for ${arg1}`);
  } else if (command === 'list-stuck') {
    const result = await pool.query<{
      id: string; state: string; kind: string; last_error_code: string | null; provider_pending: boolean;
    }>(
      `SELECT id, state, 'sync_job' AS kind, last_error_code, false AS provider_pending
         FROM sync_jobs WHERE state IN ('REVIEW','RETRY')
       UNION ALL
       SELECT id, state, 'job' AS kind, last_error_code, provider_pending
         FROM jobs WHERE state='DEAD' OR provider_pending`,
    );
    console.log(JSON.stringify(result.rows, null, 2));
  } else if (command === 'list-quarantined') {
    const result = await pool.query<{ id: string; application_id: string; state: string }>(
      `SELECT id, application_id, state FROM documents WHERE state IN ('QUARANTINED','STAFF_REVIEW')`,
    );
    console.log(JSON.stringify(result.rows, null, 2));
  } else if (command === 'list-conflicts') {
    const result = await pool.query<{ id: string; student_id: string; field_key: string; state: string }>(
      `SELECT id, student_id, field_key, state FROM sheet_edit_conflicts WHERE state='OPEN'`,
    );
    console.log(JSON.stringify(result.rows, null, 2));
  } else if (command === 'resolve-conflict' && arg1 && arg2) {
    const decision = arg2.toUpperCase();
    if (!['SHEET', 'DB', 'DISMISS'].includes(decision)) throw new Error('INVALID_DECISION');
    const fieldKey = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
    await withTransaction(pool, async (client) => {
      const conflict = await queryOne<{
        student_id: string; field_key: string; cipher_sheet_value: string | null; cipher_db_value: string | null;
      }>(
        client,
        `SELECT student_id, field_key, cipher_sheet_value, cipher_db_value
         FROM sheet_edit_conflicts WHERE id=$1 AND state='OPEN' FOR UPDATE`,
        [arg1],
      );
      if (!conflict) throw new Error('CONFLICT_NOT_FOUND');
      const app = await queryOne<{ id: string }>(
        client, `SELECT id FROM applications WHERE student_id=$1 AND status <> 'ARCHIVED' LIMIT 1`, [conflict.student_id],
      );
      if (decision === 'SHEET' && conflict.cipher_sheet_value !== null && app) {
        const val = decryptField(conflict.cipher_sheet_value, fieldKey);
        const key = sheetHeaderToFieldKey(conflict.field_key);
        await client.query(
          `INSERT INTO student_fields (application_id, field_key, cipher_confirmed_value, state, source_kind, revision, updated_at)
           VALUES ($1,$2,$3,'CONFIRMED','STAFF',1,now())
           ON CONFLICT (application_id, field_key) DO UPDATE SET
             cipher_confirmed_value=EXCLUDED.cipher_confirmed_value, state='CONFIRMED',
             source_kind='STAFF', revision=student_fields.revision+1, updated_at=now()`,
          [app.id, key, encryptField(val, fieldKey, config.KEY_VERSION)],
        );
      }
      await client.query(
        `UPDATE sheet_edit_conflicts SET state=$2, resolved_at=now() WHERE id=$1`,
        [arg1, decision === 'DISMISS' ? 'DISMISSED' : 'RESOLVED'],
      );
      if (app) {
        const retried = await client.query<{ id: string; document_id: string | null }>(
          `UPDATE sync_jobs SET state='RETRY', next_attempt_at=now(), updated_at=now()
           WHERE application_id=$1 AND state='REVIEW' AND checkpoint='SHEET_CONFLICT'
           RETURNING id, document_id`,
          [app.id],
        );
        for (const row of retried.rows) {
          await enqueueJob(client, {
            id: `job:sync:${row.id}:${randomUUID().slice(0, 8)}`,
            idempotencyKey: `sync-resolve:${row.id}:${randomUUID().slice(0, 8)}`,
            applicationId: app.id,
            documentId: row.document_id,
            kind: 'sync',
          });
        }
      }
    });
    await audit(null, 'CONFLICT_RESOLVED', arg1, decision);
    console.log(`resolved conflict ${arg1} with ${decision}`);
  } else if (command === 'reclassify' && arg1 && arg2) {
    const category = arg2.toUpperCase();
    if (!(CATEGORIES as readonly string[]).includes(category)) throw new Error('INVALID_CATEGORY');
    await withTransaction(pool, async (client) => {
      const updated = await queryOne<{ application_id: string }>(
        client,
        `UPDATE documents SET category=$2, state='STAGED', updated_at=now() WHERE id=$1 RETURNING application_id`,
        [arg1, category],
      );
      if (arg3) {
        await client.query(
          `UPDATE document_parts SET part_code=$2 WHERE document_id=$1 AND part_code='SINGLE'`,
          [arg1, arg3.toUpperCase()],
        );
      }
      if (updated) {
        await enqueueJob(client, {
          id: `job:extract:${arg1}:${randomUUID().slice(0, 8)}`,
          idempotencyKey: `reclassify:${arg1}:${category}:${randomUUID().slice(0, 8)}`,
          applicationId: updated.application_id,
          documentId: arg1,
          kind: 'extract',
        });
      }
    });
    await audit(null, 'RECLASSIFIED', arg1, category);
    console.log(`reclassified ${arg1} -> ${category}`);
  } else if (command === 'link-contact' && arg1 && arg2) {
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO contact_applications (contact_id, application_id, authorization_state, relationship, authorized_at)
         VALUES ($1,$2,'AUTHORIZED','LINKED',now())
         ON CONFLICT (contact_id, application_id) DO UPDATE SET
           authorization_state='AUTHORIZED', authorized_at=now()`,
        [arg1, arg2],
      );
      await client.query(
        `INSERT INTO conversations (contact_id, selected_application_id, revision, updated_at)
         VALUES ($1,$2,0,now())
         ON CONFLICT (contact_id) DO UPDATE SET selected_application_id=$2, revision=conversations.revision+1, updated_at=now()`,
        [arg1, arg2],
      );
    });
    await audit(arg2, 'CONTACT_LINKED', arg1, 'OK');
    console.log(`linked contact ${arg1} -> ${arg2}`);
  } else if (command === 'set-sponsor-parts' && arg1 && arg2 && arg3) {
    await defineSponsorRequirements(pool,arg1,arg2.split(','),arg3);
    console.log(`defined sponsor requirements for ${arg1}`);
  } else if (command === 'set-parent-trc' && arg1 && arg2) {
    const parent = arg2.toUpperCase();
    if (!['FATHER', 'MOTHER'].includes(parent)) throw new Error('PARENT_MUST_BE_FATHER_OR_MOTHER');
    const reason = arg3 ?? 'SINGLE_PARENT_STAFF_VERIFIED';
    await pool.query(
      `UPDATE requirements SET required_parts_json=$2::jsonb, exception_reason_code=$3, exception_at=now()
       WHERE application_id=$1 AND category='PARENTS_TRC' AND active=1`,
      [arg1, JSON.stringify([parent]), reason],
    );
    await audit(arg1, 'PARENTS_TRC_APPLICABILITY', parent, reason);
    console.log(`updated PARENTS_TRC for ${arg1} to [${parent}] (${reason})`);
  } else if (command === 'approve-owner' && arg1 && arg2 && arg3) {
    const owner = ownerForCode(arg2);
    if (!owner) throw new Error('INVALID_OWNER');
    const ownerId = owner === 'Mukter' ? 'owner:mukter' : 'owner:own';
    const fieldKey = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
    const now = new Date().toISOString();
    await withTransaction(pool, async (client) => {
      const req = await queryOne<{ application_id: string; passport_revision: number }>(
        client, `SELECT application_id, passport_revision FROM owner_assignment_requests WHERE id=$1`, [arg1],
      );
      if (!req) throw new Error('REQUEST_NOT_FOUND');
      const app = await queryOne<{ revision: number }>(
        client, `SELECT revision FROM applications WHERE id=$1`, [req.application_id],
      );
      if (!app) throw new Error('APPLICATION_NOT_FOUND');
      const ok = await approveAssignment(client, {
        requestId: arg1,
        token: hmacToken(fieldKey, `${arg1}:${req.passport_revision}`),
        adminContactId: arg3,
        ownerId,
        expectedRevision: app.revision,
        now,
      });
      if (!ok) throw new Error('APPROVAL_REJECTED');
    });
    console.log(`approved ${arg1} -> ${owner}`);
  } else if (command === 'delete-student' && arg1) {
    await withTransaction(pool, async (client) => {
      await client.query(`UPDATE applications SET status='ARCHIVED', paused=1, paused_reason=$2, updated_at=now() WHERE student_id=$1`,
        [arg1, arg2 ?? 'DELETION_REQUESTED']);
      await client.query(`UPDATE passport_identities SET status='REVOKED' WHERE student_id=$1`, [arg1]);
      await client.query(
        `UPDATE outbox SET state='CANCELLED', updated_at=now()
         WHERE application_id IN (SELECT id FROM applications WHERE student_id=$1)
           AND state IN ('QUEUED','RETRY')`,
        [arg1],
      );
    });
    await audit(null, 'STUDENT_ARCHIVED_FOR_DELETION', arg1, arg2 ?? 'REQUESTED');
    console.log(`archived student ${arg1} and cancelled pending outbox`);
  } else {
    console.log([
      'usage: admin-cli <command> [args...]',
      '  pause <applicationId> [reason]',
      '  resume <applicationId>',
      '  retry <jobOrSyncJobId>',
      '  resolve-uncertain-job <jobId> <reason>',
      '  list-stuck',
      '  list-quarantined',
      '  list-conflicts',
      '  resolve-conflict <conflictId> <SHEET|DB|DISMISS>',
      '  reclassify <documentId> <CATEGORY> [partCode]',
      '  link-contact <contactId> <applicationId>',
      '  set-sponsor-parts <applicationId> <PART_A,PART_B> <REASON_CODE>',
      '  set-parent-trc <applicationId> <FATHER|MOTHER> [reason]',
      '  approve-owner <requestId> <Mukter|Own> <adminContactId>',
      '  delete-student <studentId> [reason]',
    ].join('\n'));
  }
} finally {
  await pool.end();
}
