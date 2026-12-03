import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import type { Config } from '../config.js';
import { CATEGORIES, type Category, type Locale } from '../domain/enums.js';
import { sheetHeaderToFieldKey } from '../domain/sheet-mapping.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import {
  createAdminSession, resolveAdminSession, revokeAdminSession, rotateUploadToken,
} from '../repositories/portal-tokens.js';
import { enqueueOutboxMessage } from '../repositories/records.js';
import { enqueueJob, requeueJob } from '../repositories/ledger.js';
import { notifyPortalUpdate } from '../runtime/portal-events.js';
import {
  ADMIN_COOKIE_NAME, buildAdminCookie, clearAdminCookie, parseCookieHeader,
  verifyAdminPassphrase, verifyCsrfOrigin,
} from '../security/admin-session.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { maskPassport } from '../security/redaction.js';
import { approveOwnerAssignmentById, resolvePhoneLinkRequest } from '../conversation/admin.js';
import { defineSponsorRequirements } from '../conversation/contact-fields.js';
import { maybeTriggerFinalConfirmation } from '../conversation/final-confirmation.js';
import { t } from '../conversation/i18n.js';

export interface AdminRoutesDeps {
  readonly config: Config;
  readonly pool: Pool;
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly tokenKey: Buffer;
  readonly adminAllowlist: readonly string[];
  readonly now?: () => string;
}

export function createAdminRoutes(deps: AdminRoutesDeps): Hono {
  const app = new Hono();
  const clock = deps.now ?? (() => new Date().toISOString());

  async function isAuthorizedAdmin(c: {
    req: { method: string; header: (name: string) => string | undefined };
  }): Promise<boolean> {
    const headerToken = c.req.header('x-admin-token');
    if (headerToken && deps.config.ADMIN_OPERATIONS_TOKEN.length > 0) {
      const a = Buffer.from(headerToken, 'utf8');
      const b = Buffer.from(deps.config.ADMIN_OPERATIONS_TOKEN, 'utf8');
      if (a.length === b.length && timingSafeEqual(a, b)) return true;
    }

    const cookieToken = parseCookieHeader(c.req.header('cookie'), ADMIN_COOKIE_NAME);
    if (!cookieToken) return false;
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin && !verifyCsrfOrigin(origin, deps.config.CORS_ORIGIN)) {
        return false;
      }
    }
    return resolveAdminSession(deps.pool, {
      rawToken: cookieToken,
      tokenKey: deps.tokenKey,
      now: clock(),
    });
  }

  app.post('/login', async (c) => {
    const body = await c.req.json<{ passphrase?: string }>().catch(() => null);
    if (!verifyAdminPassphrase(body?.passphrase, deps.config.ADMIN_OPERATIONS_TOKEN)) {
      return c.json({ error: 'INVALID_PASSPHRASE' }, 401);
    }
    const session = await createAdminSession(deps.pool, {
      tokenKey: deps.tokenKey,
      ttlHours: deps.config.ADMIN_SESSION_TTL_HOURS,
      now: clock(),
    });
    c.header('Set-Cookie', buildAdminCookie(session.rawToken, {
      domain: deps.config.COOKIE_DOMAIN,
      secure: deps.config.COOKIE_SECURE,
      maxAgeSeconds: deps.config.ADMIN_SESSION_TTL_HOURS * 3600,
    }));
    return c.json({ ok: true, expiresAt: session.expiresAt });
  });

  app.post('/logout', async (c) => {
    const cookieToken = parseCookieHeader(c.req.header('cookie'), ADMIN_COOKIE_NAME);
    if (cookieToken) {
      await revokeAdminSession(deps.pool, { rawToken: cookieToken, tokenKey: deps.tokenKey, now: clock() });
    }
    c.header('Set-Cookie', clearAdminCookie({
      domain: deps.config.COOKIE_DOMAIN,
      secure: deps.config.COOKIE_SECURE,
    }));
    return c.json({ ok: true });
  });

  app.get('/me', async (c) => {
    const authenticated = await isAuthorizedAdmin(c);
    return c.json({ authenticated });
  });

  app.use('/*', async (c, next) => {
    if (c.req.path.endsWith('/login') || c.req.path.endsWith('/logout') || c.req.path.endsWith('/me')) {
      return next();
    }
    if (!(await isAuthorizedAdmin(c))) {
      return c.json({ error: 'UNAUTHORIZED' }, 403);
    }
    return next();
  });

  app.get('/overview', async (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase();

    const approvals = await deps.pool.query<{
      id: string; application_id: string; created_at: Date; expires_at: Date;
      degree: string | null; current_country: string | null; confirmed_nationality: string | null;
      cipher_confirmed_full_name: string | null; cipher_passport_number: string | null;
    }>(
      `SELECT oar.id, oar.application_id, oar.created_at, oar.expires_at,
              a.degree, a.current_country, a.confirmed_nationality,
              s.cipher_confirmed_full_name, pi.cipher_passport_number
       FROM owner_assignment_requests oar
       JOIN applications a ON a.id = oar.application_id
       LEFT JOIN students s ON s.id = a.student_id
       LEFT JOIN passport_identities pi ON pi.student_id = s.id AND pi.status = 'CURRENT'
       WHERE oar.state = 'PENDING'
       ORDER BY oar.created_at ASC`,
    );

    const pendingApprovals = approvals.rows.map((r) => {
      let fullName = '';
      let maskedPassport = '••••';
      try { if (r.cipher_confirmed_full_name) fullName = decryptField(r.cipher_confirmed_full_name, deps.fieldKey); } catch { /* ignore */ }
      try { if (r.cipher_passport_number) maskedPassport = maskPassport(decryptField(r.cipher_passport_number, deps.fieldKey)); } catch { /* ignore */ }
      return {
        id: r.id,
        applicationId: r.application_id,
        fullName,
        maskedPassport,
        nationality: r.confirmed_nationality,
        country: r.current_country,
        degree: r.degree,
        createdAt: r.created_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
      };
    });

    const phoneLinks = await deps.pool.query<{
      id: string; existing_application_id: string; created_at: Date;
      cipher_confirmed_full_name: string | null;
    }>(
      `SELECT p.id, p.existing_application_id, p.created_at, s.cipher_confirmed_full_name
       FROM phone_link_requests p
       JOIN students s ON s.id = p.existing_student_id
       WHERE p.state = 'PENDING'
       ORDER BY p.created_at ASC`,
    );

    const pendingPhoneLinks = phoneLinks.rows.map((r) => {
      let fullName = '';
      try { if (r.cipher_confirmed_full_name) fullName = decryptField(r.cipher_confirmed_full_name, deps.fieldKey); } catch { /* ignore */ }
      return {
        id: r.id,
        existingApplicationId: r.existing_application_id,
        fullName,
        createdAt: r.created_at.toISOString(),
      };
    });

    const appRows = await deps.pool.query<{
      id: string; status: string; paused: number; paused_reason: string | null;
      degree: string | null; current_country: string | null; visa_type: string | null;
      locale: Locale; owner_id: string | null; cipher_confirmed_full_name: string | null;
      updated_at: Date;
    }>(
      `SELECT a.id, a.status, a.paused, a.paused_reason, a.degree, a.current_country, a.visa_type,
              a.locale, a.owner_id, s.cipher_confirmed_full_name, a.updated_at
       FROM applications a
       LEFT JOIN students s ON s.id = a.student_id
       WHERE a.status <> 'ARCHIVED'
       ORDER BY a.updated_at DESC
       LIMIT 100`,
    );

    const reqRows = await deps.pool.query<{
      application_id: string; category: string; mandatory: number; status: string;
      required_parts_json: string[]; exception_reason_code: string | null;
    }>(
      `SELECT application_id, category, mandatory, status, required_parts_json, exception_reason_code
       FROM requirements WHERE active = 1 ORDER BY mandatory DESC, category ASC`,
    );
    const reqsByApp = new Map<string, Array<Record<string, unknown>>>();
    for (const r of reqRows.rows) {
      const list = reqsByApp.get(r.application_id) ?? [];
      list.push({
        category: r.category,
        mandatory: r.mandatory === 1,
        status: r.status,
        requiredParts: r.required_parts_json,
        exceptionReason: r.exception_reason_code,
      });
      reqsByApp.set(r.application_id, list);
    }

    const applications = appRows.rows
      .map((a) => {
        let fullName = '';
        try { if (a.cipher_confirmed_full_name) fullName = decryptField(a.cipher_confirmed_full_name, deps.fieldKey); } catch { /* ignore */ }
        return {
          id: a.id,
          fullName,
          status: a.status,
          paused: a.paused === 1,
          pausedReason: a.paused_reason,
          ownerId: a.owner_id,
          degree: a.degree,
          country: a.current_country,
          visaType: a.visa_type,
          locale: a.locale,
          updatedAt: a.updated_at.toISOString(),
          requirements: reqsByApp.get(a.id) ?? [],
        };
      })
      .filter((a) => !q || a.id.toLowerCase().includes(q) || a.fullName.toLowerCase().includes(q));

    const conflictsRes = await deps.pool.query<{
      id: string; student_id: string; field_key: string;
      cipher_base_value: string | null; cipher_sheet_value: string | null; cipher_db_value: string | null;
    }>(
      `SELECT id, student_id, field_key, cipher_base_value, cipher_sheet_value, cipher_db_value
       FROM sheet_edit_conflicts WHERE state='OPEN'`,
    );
    const conflicts = conflictsRes.rows.map((r) => ({
      id: r.id,
      studentId: r.student_id,
      fieldKey: r.field_key,
      baseValue: r.cipher_base_value ? decryptField(r.cipher_base_value, deps.fieldKey) : null,
      sheetValue: r.cipher_sheet_value ? decryptField(r.cipher_sheet_value, deps.fieldKey) : null,
      dbValue: r.cipher_db_value ? decryptField(r.cipher_db_value, deps.fieldKey) : null,
    }));

    const quarantined = (await deps.pool.query<{
      id: string; application_id: string; category: string | null; state: string; last_error_code: string | null;
    }>(
      `SELECT id, application_id, category, state, last_error_code
       FROM documents WHERE state IN ('QUARANTINED','STAFF_REVIEW')`,
    )).rows;

    const stuckJobs = (await deps.pool.query<{
      id: string; state: string; kind: string; last_error_code: string | null;
    }>(
      `SELECT id, state, 'sync_job' AS kind, last_error_code FROM sync_jobs WHERE state IN ('REVIEW','RETRY')
       UNION ALL
       SELECT id, state, 'job' AS kind, last_error_code FROM jobs WHERE state='DEAD' OR provider_pending`,
    )).rows;

    return c.json({
      pendingApprovals,
      pendingPhoneLinks,
      applications,
      conflicts,
      quarantined,
      stuckJobs,
    });
  });

  app.post('/approvals/:requestId', async (c) => {
    const body = await c.req.json<{ ownerCode?: string }>().catch(() => null);
    if (body?.ownerCode !== 'Mukter' && body?.ownerCode !== 'Own') {
      return c.json({ error: 'INVALID_OWNER' }, 400);
    }
    const result = await approveOwnerAssignmentById(
      deps.pool,
      {
        fieldKey: deps.fieldKey,
        keyVersion: deps.config.KEY_VERSION,
        tokenKey: deps.tokenKey,
        portalBaseUrl: deps.config.PORTAL_BASE_URL,
        uploadTokenTtlDays: deps.config.UPLOAD_TOKEN_TTL_DAYS,
      },
      {
        requestId: c.req.param('requestId'),
        ownerCode: body.ownerCode,
        adminContactId: 'admin:web',
        now: clock(),
      },
    );
    if (!result.accepted) return c.json({ error: result.reason }, 409);
    return c.json({ ok: true });
  });

  app.post('/phone-links/:requestId', async (c) => {
    const body = await c.req.json<{ decision?: string }>().catch(() => null);
    if (body?.decision !== 'APPROVE' && body?.decision !== 'REJECT') {
      return c.json({ error: 'INVALID_DECISION' }, 400);
    }
    const result = await resolvePhoneLinkRequest(
      deps.pool,
      {
        waHmacKey: deps.waHmacKey,
        fieldKey: deps.fieldKey,
        keyVersion: deps.config.KEY_VERSION,
        adminAllowlist: deps.adminAllowlist,
        tokenKey: deps.tokenKey,
        portalBaseUrl: deps.config.PORTAL_BASE_URL,
        uploadTokenTtlDays: deps.config.UPLOAD_TOKEN_TTL_DAYS,
      },
      {
        requestId: c.req.param('requestId'),
        decision: body.decision,
        now: clock(),
      },
    );
    if (!result.accepted) return c.json({ error: result.reason }, 409);
    return c.json({ ok: true });
  });

  app.post('/applications/:id/waive', async (c) => {
    const applicationId = c.req.param('id');
    const body = await c.req.json<{ category?: string; reason?: string }>().catch(() => null);
    const category = body?.category?.trim().toUpperCase() ?? '';
    const reason = body?.reason?.trim() ?? '';
    if (!CATEGORIES.includes(category as Category) || reason.length < 3) {
      return c.json({ error: 'CATEGORY_AND_REASON_REQUIRED' }, 400);
    }
    const now = clock();
    const updated = await withTransaction(deps.pool, async (client) => {
      const res = await client.query(
        `UPDATE requirements
         SET status='EXEMPT', exception_reason_code=$3, exception_staff_id='ADMIN_WEB', exception_at=$4
         WHERE application_id=$1 AND category=$2 AND active=1`,
        [applicationId, category, reason.slice(0, 120), now],
      );
      if ((res.rowCount ?? 0) === 0) return false;
      await client.query(
        `INSERT INTO audit_events (id, application_id, actor_kind, actor_id, action, object_id, result_code, event_at)
         VALUES ($1,$2,'STAFF','ADMIN_WEB','REQUIREMENT_WAIVED',$3,$4,$5)`,
        [`audit:waive:${randomUUID()}`, applicationId, category, reason.slice(0, 64), now],
      );
      return true;
    });
    if (!updated) return c.json({ error: 'REQUIREMENT_NOT_FOUND' }, 404);
    await notifyPortalUpdate(deps.pool, applicationId);
    await maybeTriggerFinalConfirmation(deps.pool, {
      fieldKey: deps.fieldKey,
      keyVersion: deps.config.KEY_VERSION,
      tokenKey: deps.tokenKey,
      portalBaseUrl: deps.config.PORTAL_BASE_URL,
      uploadTokenTtlDays: deps.config.UPLOAD_TOKEN_TTL_DAYS,
      now,
    }, applicationId);
    return c.json({ ok: true });
  });

  app.post('/applications/:id/sponsor-parts', async (c) => {
    const applicationId = c.req.param('id');
    const body = await c.req.json<{ parts?: string[]; reason?: string }>().catch(() => null);
    const parts = (body?.parts ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
    const reason = body?.reason?.trim() ?? '';
    if (parts.length === 0 || reason.length < 3) {
      return c.json({ error: 'PARTS_AND_REASON_REQUIRED' }, 400);
    }
    await defineSponsorRequirements(deps.pool, applicationId, parts, reason);
    await notifyPortalUpdate(deps.pool, applicationId);
    return c.json({ ok: true });
  });

  app.post('/applications/:id/pause', async (c) => {
    const applicationId = c.req.param('id');
    const body = await c.req.json<{ reason?: string }>().catch(() => null);
    const now = clock();
    await deps.pool.query(
      `UPDATE applications SET paused=1, paused_reason=$2, revision=revision+1, updated_at=$3 WHERE id=$1`,
      [applicationId, body?.reason?.trim() || 'STAFF_TAKEOVER', now],
    );
    await deps.pool.query(
      `INSERT INTO audit_events (id, application_id, actor_kind, actor_id, action, object_id, result_code, event_at)
       VALUES ($1,$2,'STAFF','ADMIN_WEB','PAUSED',$2,'OK',$3)`,
      [`audit:pause:${randomUUID()}`, applicationId, now],
    );
    await notifyPortalUpdate(deps.pool, applicationId);
    return c.json({ ok: true });
  });

  app.post('/applications/:id/resume', async (c) => {
    const applicationId = c.req.param('id');
    const now = clock();
    await deps.pool.query(
      `UPDATE applications SET paused=0, paused_reason=NULL, revision=revision+1, updated_at=$2 WHERE id=$1`,
      [applicationId, now],
    );
    await deps.pool.query(
      `INSERT INTO audit_events (id, application_id, actor_kind, actor_id, action, object_id, result_code, event_at)
       VALUES ($1,$2,'STAFF','ADMIN_WEB','RESUMED',$2,'OK',$3)`,
      [`audit:resume:${randomUUID()}`, applicationId, now],
    );
    await notifyPortalUpdate(deps.pool, applicationId);
    return c.json({ ok: true });
  });

  app.post('/applications/:id/send-link', async (c) => {
    const applicationId = c.req.param('id');
    const now = clock();
    const sent = await withTransaction(deps.pool, async (client) => {
      const appRow = await queryOne<{ locale: Locale }>(client, `SELECT locale FROM applications WHERE id=$1`, [applicationId]);
      const contact = await queryOne<{ contact_id: string }>(
        client,
        `SELECT contact_id FROM contact_applications WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
        [applicationId],
      );
      if (!appRow || !contact) return false;
      const token = await rotateUploadToken(client, {
        applicationId,
        contactId: contact.contact_id,
        tokenKey: deps.tokenKey,
        ttlDays: deps.config.UPLOAD_TOKEN_TTL_DAYS,
        now,
      });
      const link = `${deps.config.PORTAL_BASE_URL.replace(/\/+$/, '')}/u/${token.rawToken}`;
      await enqueueOutboxMessage(client, {
        id: `outbox:admin-link:${randomUUID()}`,
        idempotencyKey: `admin-link:${applicationId}:${now}`,
        contactId: contact.contact_id,
        applicationId,
        messageKind: 'PORTAL_LINK',
        payload: t(appRow.locale,
          `Here is your updated personal upload link:\n${link}`,
          `এখানে আপনার নতুন ব্যক্তিগত আপলোড লিংক:\n${link}`),
        fieldKey: deps.fieldKey,
        keyVersion: deps.config.KEY_VERSION,
        now,
      });
      return true;
    });
    if (!sent) return c.json({ error: 'APPLICATION_OR_CONTACT_NOT_FOUND' }, 404);
    return c.json({ ok: true });
  });

  app.post('/conflicts/:conflictId/resolve', async (c) => {
    const conflictId = c.req.param('conflictId');
    const body = await c.req.json<{ decision?: string }>().catch(() => null);
    const decision = body?.decision?.toUpperCase();
    if (decision !== 'SHEET' && decision !== 'DB' && decision !== 'DISMISS') {
      return c.json({ error: 'INVALID_DECISION' }, 400);
    }
    await withTransaction(deps.pool, async (client) => {
      const conflict = await queryOne<{
        student_id: string; field_key: string; cipher_sheet_value: string | null;
      }>(
        client,
        `SELECT student_id, field_key, cipher_sheet_value
         FROM sheet_edit_conflicts WHERE id=$1 AND state='OPEN' FOR UPDATE`,
        [conflictId],
      );
      if (!conflict) throw new Error('CONFLICT_NOT_FOUND');
      const appRow = await queryOne<{ id: string }>(
        client,
        `SELECT id FROM applications WHERE student_id=$1 AND status <> 'ARCHIVED' LIMIT 1`,
        [conflict.student_id],
      );
      if (decision === 'SHEET' && conflict.cipher_sheet_value !== null && appRow) {
        const val = decryptField(conflict.cipher_sheet_value, deps.fieldKey);
        const key = sheetHeaderToFieldKey(conflict.field_key);
        await client.query(
          `INSERT INTO student_fields (application_id, field_key, cipher_confirmed_value, state, source_kind, revision, updated_at)
           VALUES ($1,$2,$3,'CONFIRMED','STAFF',1,now())
           ON CONFLICT (application_id, field_key) DO UPDATE SET
             cipher_confirmed_value=EXCLUDED.cipher_confirmed_value, state='CONFIRMED',
             source_kind='STAFF', revision=student_fields.revision+1, updated_at=now()`,
          [appRow.id, key, encryptField(val, deps.fieldKey, deps.config.KEY_VERSION)],
        );
      }
      await client.query(
        `UPDATE sheet_edit_conflicts SET state=$2, resolved_at=now() WHERE id=$1`,
        [conflictId, decision === 'DISMISS' ? 'DISMISSED' : 'RESOLVED'],
      );
      if (appRow) {
        const retried = await client.query<{ id: string; document_id: string | null }>(
          `UPDATE sync_jobs SET state='RETRY', next_attempt_at=now(), updated_at=now()
           WHERE application_id=$1 AND state='REVIEW' RETURNING id, document_id`,
          [appRow.id],
        );
        for (const s of retried.rows) {
          await enqueueJob(client, {
            id: `job:reconcile:${s.id}:${Date.now()}`,
            idempotencyKey: `reconcile:${s.id}:${Date.now()}`,
            applicationId: appRow.id,
            ...(s.document_id ? { documentId: s.document_id } : {}),
            kind: 'sync',
          });
        }
      }
    });
    return c.json({ ok: true });
  });

  app.post('/jobs/:jobId/retry', async (c) => {
    const jobId = c.req.param('jobId');
    await withTransaction(deps.pool, async (client) => {
      await requeueJob(client, jobId);
      await client.query(
        `UPDATE sync_jobs SET state='RETRY', next_attempt_at=now(), lease_token=NULL,
           lease_until=NULL, updated_at=now()
         WHERE id=$1 AND state IN ('REVIEW','RETRY')`,
        [jobId],
      );
    });
    return c.json({ ok: true });
  });

  return app;
}
