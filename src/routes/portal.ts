import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import type { Config } from '../config.js';
import type { StagingStorage } from '../adapters/storage.js';
import { CATEGORIES, type Category, type Locale } from '../domain/enums.js';
import { documentLabel } from '../domain/sheet-mapping.js';
import { resolveUploadToken } from '../repositories/portal-tokens.js';
import { queryOne } from '../repositories/db.js';
import { defaultStagingQuotas, finalizeStaging, releaseStaging, reserveStaging } from '../repositories/staging-quota.js';
import { acceptInbound } from '../repositories/inbox.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { maskPassport } from '../security/redaction.js';
import { diskUsagePercent } from '../security/scanner.js';
import { hasValidSensitiveMediaConsent, privacyAcknowledged, sensitiveIntakeAllowed } from '../conversation/consent.js';
import { applyFinalConfirmation } from '../conversation/final-confirmation.js';
import { notifyPortalUpdate, type PortalEventBus } from '../runtime/portal-events.js';

export interface PortalRoutesDeps {
  readonly config: Config;
  readonly pool: Pool;
  readonly storage: StagingStorage;
  readonly storageKey: Buffer;
  readonly fieldKey: Buffer;
  readonly tokenKey: Buffer;
  readonly eventBus?: PortalEventBus;
  readonly now?: () => string;
}

const ALLOWED_UPLOAD_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const SENTINEL_PARTS = new Set(['STAFF_REVIEW_PENDING', 'STAFF_DEFINED_PENDING']);

function partLabel(partCode: string, locale: Locale): string {
  const upper = partCode.toUpperCase();
  if (upper === 'SINGLE') return '';
  if (upper === 'FRONT') return locale === 'bn' ? 'সামনের দিক' : 'Front';
  if (upper === 'BACK') return locale === 'bn' ? 'পিছনের দিক' : 'Back';
  if (upper === 'FATHER') return locale === 'bn' ? 'বাবার' : 'Father';
  if (upper === 'MOTHER') return locale === 'bn' ? 'মায়ের' : 'Mother';
  return partCode;
}

export function createPortalRoutes(deps: PortalRoutesDeps): Hono {
  const app = new Hono();
  const clock = deps.now ?? (() => new Date().toISOString());

  app.get('/:token/state', async (c) => {
    const rawToken = c.req.param('token');
    const resolved = await resolveUploadToken(deps.pool, {
      rawToken,
      tokenKey: deps.tokenKey,
      now: clock(),
    });
    if (!resolved) return c.json({ error: 'INVALID_OR_EXPIRED_TOKEN' }, 401);

    const appRow = await queryOne<{
      id: string;
      status: string;
      locale: Locale;
      degree: string | null;
      current_country: string | null;
      visa_type: string | null;
      paused: number;
      student_id: string | null;
    }>(
      deps.pool,
      `SELECT id, status, locale, degree, current_country, visa_type, paused, student_id
       FROM applications WHERE id=$1`,
      [resolved.applicationId],
    );
    if (!appRow) return c.json({ error: 'APPLICATION_NOT_FOUND' }, 404);

    let fullName = '';
    if (appRow.student_id) {
      const student = await queryOne<{ cipher_confirmed_full_name: string }>(
        deps.pool, `SELECT cipher_confirmed_full_name FROM students WHERE id=$1`, [appRow.student_id],
      );
      if (student) {
        try {
          fullName = decryptField(student.cipher_confirmed_full_name, deps.fieldKey);
        } catch { /* ignore */ }
      }
    }

    let maskedPassport = '••••';
    if (appRow.student_id) {
      const pid = await queryOne<{ cipher_passport_number: string }>(
        deps.pool,
        `SELECT cipher_passport_number FROM passport_identities WHERE student_id=$1 AND status='CURRENT'`,
        [appRow.student_id],
      );
      if (pid) {
        try {
          maskedPassport = maskPassport(decryptField(pid.cipher_passport_number, deps.fieldKey));
        } catch { /* ignore */ }
      }
    }

    const reqRows = await deps.pool.query<{
      category: string;
      mandatory: number;
      required_parts_json: string[];
      status: string;
      exception_reason_code: string | null;
    }>(
      `SELECT category, mandatory, required_parts_json, status, exception_reason_code
       FROM requirements WHERE application_id=$1 AND active=1
       ORDER BY mandatory DESC, category ASC`,
      [appRow.id],
    );

    const docRows = await deps.pool.query<{
      id: string;
      category: string | null;
      target_part_code: string | null;
      state: string;
      revision: number;
      last_error_code: string | null;
      saved_at: Date | null;
      updated_at: Date;
    }>(
      `SELECT id, category, target_part_code, state, revision, last_error_code, saved_at, updated_at
       FROM documents
       WHERE application_id=$1 AND state <> 'SUPERSEDED'
       ORDER BY updated_at DESC`,
      [appRow.id],
    );

    const latestBySlot = new Map<string, (typeof docRows.rows)[number]>();
    for (const d of docRows.rows) {
      if (!d.category) continue;
      const key = `${d.category}:${d.target_part_code ?? 'SINGLE'}`;
      if (!latestBySlot.has(key)) latestBySlot.set(key, d);
    }

    const missingSlots: Array<Record<string, unknown>> = [];
    const staffBlockedSlots: Array<Record<string, unknown>> = [];
    const uploadedSlots: Array<Record<string, unknown>> = [];
    let mandatoryDone = 0;
    let mandatoryTotal = 0;
    let optionalDone = 0;
    let optionalTotal = 0;

    for (const req of reqRows.rows) {
      const isMandatory = req.mandatory === 1;
      const parts = req.required_parts_json.length > 0 ? req.required_parts_json : ['SINGLE'];
      const label = documentLabel(req.category);

      if (parts.some((p) => SENTINEL_PARTS.has(p))) {
        if (isMandatory) mandatoryTotal += 1;
        else optionalTotal += 1;
        staffBlockedSlots.push({
          category: req.category,
          label,
          mandatory: isMandatory,
          reason: req.exception_reason_code ?? parts[0],
        });
        continue;
      }

      if (req.status === 'EXEMPT') {
        if (isMandatory) {
          mandatoryTotal += 1;
          mandatoryDone += 1;
        } else {
          optionalTotal += 1;
          optionalDone += 1;
        }
        uploadedSlots.push({
          category: req.category,
          label,
          mandatory: isMandatory,
          partCode: 'SINGLE',
          partLabel: '',
          status: 'EXEMPT',
          exceptionReason: req.exception_reason_code,
        });
        continue;
      }

      for (const part of parts) {
        if (isMandatory) mandatoryTotal += 1;
        else optionalTotal += 1;
        const doc = latestBySlot.get(`${req.category}:${part}`);
        if (doc && doc.state === 'SAVED') {
          if (isMandatory) mandatoryDone += 1;
          else optionalDone += 1;
          uploadedSlots.push({
            category: req.category,
            label,
            mandatory: isMandatory,
            partCode: part,
            partLabel: partLabel(part, appRow.locale),
            status: 'SAVED',
            documentId: doc.id,
            version: doc.revision,
            savedAt: doc.saved_at?.toISOString() ?? doc.updated_at.toISOString(),
          });
        } else {
          missingSlots.push({
            category: req.category,
            label,
            mandatory: isMandatory,
            partCode: part,
            partLabel: partLabel(part, appRow.locale),
            status: 'MISSING',
            ...(doc ? {
              activeUpload: {
                documentId: doc.id,
                state: doc.state,
                ...(doc.last_error_code ? { errorCode: doc.last_error_code } : {}),
              },
            } : {}),
          });
        }
      }
    }

    let finalReview: Record<string, unknown> | null = null;
    if (appRow.status === 'AWAITING_FINAL_CONFIRMATION') {
      const open = await queryOne<{
        id: string;
        token_hmac: string;
        cipher_approved_snapshot: string | null;
      }>(
        deps.pool,
        `SELECT id, token_hmac, cipher_approved_snapshot
         FROM confirmations
         WHERE application_id=$1 AND document_id IS NULL AND status='OPEN'
         LIMIT 1`,
        [appRow.id],
      );
      if (open) {
        const snapshot = open.cipher_approved_snapshot
          ? JSON.parse(decryptField(open.cipher_approved_snapshot, deps.fieldKey)) as Record<string, string>
          : {};
        const fields = Object.entries(snapshot).map(([key, value]) => ({
          key,
          value: key === 'passport_number' ? maskPassport(value) : value,
          editable: key !== 'passport_number',
        }));
        finalReview = {
          confirmationId: open.id,
          code: open.token_hmac.slice(0, 8),
          fields,
          warnings: [],
        };
      }
    }

    return c.json({
      application: {
        id: appRow.id,
        status: appRow.status,
        locale: appRow.locale,
        fullName,
        maskedPassport,
        degree: appRow.degree,
        currentCountry: appRow.current_country,
        visaType: appRow.visa_type,
        paused: appRow.paused === 1,
      },
      missingSlots,
      staffBlockedSlots,
      uploadedSlots,
      counts: { mandatoryDone, mandatoryTotal, optionalDone, optionalTotal },
      finalReview,
    });
  });

  app.post('/:token/upload', async (c) => {
    const rawToken = c.req.param('token');
    const now = clock();
    const resolved = await resolveUploadToken(deps.pool, {
      rawToken,
      tokenKey: deps.tokenKey,
      now,
    });
    if (!resolved) return c.json({ error: 'INVALID_OR_EXPIRED_TOKEN' }, 401);

    const appRow = await queryOne<{ id: string; status: string; paused: number }>(
      deps.pool,
      `SELECT id, status, paused FROM applications WHERE id=$1`,
      [resolved.applicationId],
    );
    if (!appRow) return c.json({ error: 'APPLICATION_NOT_FOUND' }, 404);
    if (appRow.paused === 1) return c.json({ error: 'APPLICATION_PAUSED' }, 409);
    if (!['COLLECTING', 'AWAITING_FINAL_CONFIRMATION', 'COMPLETE'].includes(appRow.status)) {
      return c.json({ error: 'APPLICATION_NOT_COLLECTING' }, 409);
    }

    const allowed = sensitiveIntakeAllowed({
      featureEnabled: deps.config.DIRECT_SENSITIVE_MEDIA_ENABLED,
      privacyAcked: await privacyAcknowledged(deps.pool, appRow.id),
      consentValid: await hasValidSensitiveMediaConsent(deps.pool, {
        applicationId: appRow.id,
        contactId: resolved.contactId,
      }),
    });
    if (!allowed) return c.json({ error: 'CONSENT_REQUIRED' }, 403);

    const categoryRaw = (c.req.header('x-category') ?? '').trim().toUpperCase();
    if (!CATEGORIES.includes(categoryRaw as Category)) {
      return c.json({ error: 'INVALID_CATEGORY' }, 400);
    }
    const partCode = (c.req.header('x-part-code') ?? 'SINGLE').trim().toUpperCase();
    if (SENTINEL_PARTS.has(partCode)) {
      return c.json({ error: 'STAFF_ACTION_REQUIRED' }, 409);
    }

    const mimeType = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!ALLOWED_UPLOAD_MIMES.has(mimeType)) {
      return c.json({ error: 'UNSUPPORTED_MIME' }, 415);
    }

    const diskPct = await diskUsagePercent(deps.config.TEMP_STORAGE_ROOT).catch(() => 0);
    if (diskPct >= deps.config.DISK_HIGH_WATERMARK) {
      return c.json({ error: 'STORAGE_CAPACITY_PAUSED' }, 503);
    }

    const body = c.req.raw.body;
    if (!body) return c.json({ error: 'EMPTY_BODY' }, 400);

    const docId = `doc:${randomUUID()}`;
    const partId = `part:${randomUUID()}`;
    const stagingKey = `drafts/${appRow.id}/${docId}/${randomUUID()}/original.bin`;
    const reservation = await reserveStaging(
      deps.pool,
      deps.config.TEMP_STORAGE_ROOT,
      {
        ...defaultStagingQuotas,
        globalBytes: deps.config.STAGING_GLOBAL_BYTES,
        globalFiles: deps.config.STAGING_GLOBAL_FILES,
        contactBytes: deps.config.STAGING_CONTACT_BYTES,
        contactFiles: deps.config.STAGING_CONTACT_FILES,
        minFreeBytes: deps.config.STAGING_MIN_FREE_BYTES,
      },
      { contactId: resolved.contactId, bytes: deps.config.MAX_FILE_BYTES + 28, key: stagingKey },
    );

    let stored;
    try {
      if (!deps.storage.putStream) {
        throw new Error('STREAMING_STORAGE_REQUIRED');
      }
      stored = await deps.storage.putStream(reservation.key, body, deps.storageKey, deps.config.MAX_FILE_BYTES);
    } catch (error) {
      await releaseStaging(deps.pool, reservation.id);
      if (error instanceof Error && (error as { code?: string }).code === 'UPLOAD_OVERSIZE') {
        return c.json({ error: 'OVERSIZE' }, 413);
      }
      throw error;
    }

    const messageId = `portal:${randomUUID()}`;
    const replacesIdHeader = c.req.header('x-replaces-document-id')?.trim() || null;

    await finalizeStaging(deps.pool, reservation.id, async (client) => {
      const priorSaved = replacesIdHeader
        ? await queryOne<{ id: string; revision: number }>(
          client,
          `SELECT id, revision FROM documents WHERE id=$1 AND application_id=$2 AND state='SAVED'`,
          [replacesIdHeader, appRow.id],
        )
        : await queryOne<{ id: string; revision: number }>(
          client,
          `SELECT id, revision FROM documents
           WHERE application_id=$1 AND category=$2 AND COALESCE(target_part_code,'SINGLE')=$3 AND state='SAVED'
           ORDER BY revision DESC LIMIT 1`,
          [appRow.id, categoryRaw, partCode],
        );

      const nextRevision = (priorSaved?.revision ?? 0) + 1;
      const retentionDays = deps.config.TEMP_RETENTION_DAYS;
      const tempExpiresAt = new Date(new Date(now).getTime() + retentionDays * 86_400_000).toISOString();

      await acceptInbound(client, {
        messageId,
        contactId: resolved.contactId,
        applicationId: appRow.id,
        kind: 'portal_upload',
        summary: `portal:${categoryRaw}:${partCode}`,
        fieldKey: deps.fieldKey,
        keyVersion: deps.config.KEY_VERSION,
        now,
        jobId: `job:ingest:${docId}`,
        jobKind: 'ingest',
      });

      await client.query(
        `INSERT INTO documents
           (id, application_id, source_message_id, category, target_part_code, revision,
            state, replaces_document_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'RECEIVED',$7,$8,$8)`,
        [docId, appRow.id, messageId, categoryRaw, partCode, nextRevision, priorSaved?.id ?? null, now],
      );
      await client.query(
        `INSERT INTO document_parts
           (id, document_id, part_code, staging_key, cipher_media_id, mime_type,
            byte_size, sha256, scan_status, temporary_expires_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10)`,
        [
          partId,
          docId,
          partCode,
          reservation.key,
          encryptField(`staged:${reservation.key}`, deps.fieldKey, deps.config.KEY_VERSION),
          mimeType,
          stored.byteSize,
          stored.sha256,
          tempExpiresAt,
          now,
        ],
      );
      await client.query(
        `UPDATE jobs SET document_id=$2 WHERE idempotency_key=$1`,
        [`inbound:${messageId}`, docId],
      );
    });

    await notifyPortalUpdate(deps.pool, appRow.id);
    return c.json({ documentId: docId, state: 'RECEIVED' }, 201);
  });

  app.post('/:token/confirm', async (c) => {
    const rawToken = c.req.param('token');
    const now = clock();
    const resolved = await resolveUploadToken(deps.pool, {
      rawToken,
      tokenKey: deps.tokenKey,
      now,
    });
    if (!resolved) return c.json({ error: 'INVALID_OR_EXPIRED_TOKEN' }, 401);

    const body = await c.req.json<{ code?: string; edits?: Record<string, string> }>().catch(() => null);
    if (!body?.code) return c.json({ error: 'CODE_REQUIRED' }, 400);

    const result = await applyFinalConfirmation(
      deps.pool,
      {
        fieldKey: deps.fieldKey,
        keyVersion: deps.config.KEY_VERSION,
        tokenKey: deps.tokenKey,
        portalBaseUrl: deps.config.PORTAL_BASE_URL,
        uploadTokenTtlDays: deps.config.UPLOAD_TOKEN_TTL_DAYS,
        now,
      },
      {
        applicationId: resolved.applicationId,
        contactId: resolved.contactId,
        code: body.code,
        ...(body.edits ? { edits: body.edits } : {}),
      },
    );
    if (!result.ok) return c.json({ error: result.reason ?? 'CONFIRM_FAILED' }, 409);
    return c.json({ ok: true, status: 'COMPLETE' });
  });

  app.get('/:token/events', async (c) => {
    const rawToken = c.req.param('token');
    const resolved = await resolveUploadToken(deps.pool, {
      rawToken,
      tokenKey: deps.tokenKey,
      now: clock(),
    });
    if (!resolved) return c.json({ error: 'INVALID_OR_EXPIRED_TOKEN' }, 401);

    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': connected\n\n'));
        const unsubscribe = deps.eventBus?.subscribe((appId) => {
          if (appId === resolved.applicationId) {
            try {
              controller.enqueue(encoder.encode(`event: update\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`));
            } catch { /* stream closed */ }
          }
        }) ?? (() => {});

        const pingTimer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'));
          } catch { /* stream closed */ }
        }, 25_000);
        pingTimer.unref();

        cleanup = () => {
          clearInterval(pingTimer);
          unsubscribe();
        };

        c.req.raw.signal.addEventListener('abort', () => {
          cleanup?.();
          try { controller.close(); } catch { /* already closed */ }
        });
      },
      cancel() {
        cleanup?.();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
      },
    });
  });

  return app;
}
