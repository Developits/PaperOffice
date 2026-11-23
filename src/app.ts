import { Hono } from 'hono';
import type { Pool } from 'pg';
import type { Config } from './config.js';
import { verifyWebhookSignature } from './security/signature.js';
import { normalizeWebhook } from './conversation/webhook.js';
import {
  normalizeGupshupWebhook, verifyGupshupWebhookToken,
} from './conversation/gupshup-webhook.js';
import {
  normalizeOpenWaWebhook, verifyOpenWaWebhookSignature,
} from './conversation/openwa-webhook.js';
import { handleInboundMessage } from './conversation/messages.js';
import { applyProviderStatus } from './jobs/outbox.js';
import { increment, snapshot } from './security/metrics.js';
import { migrationVersions } from './repositories/migrations.js';

export interface AppDependencies {
  readonly config: Config;
  readonly pool: Pool;
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly adminAllowlist: readonly string[];
  readonly now?: () => string;
}

export function createApp(deps: AppDependencies): Hono {
  const { config, pool, waHmacKey, fieldKey, adminAllowlist } = deps;
  const clock = deps.now ?? (() => new Date().toISOString());
  const app = new Hono();

  app.get('/', (c) => c.json({
    service: 'PaperOffice',
    ok: true,
    whatsappProvider: config.WHATSAPP_PROVIDER,
    webhook: config.WHATSAPP_PROVIDER === 'gupshup'
      ? '/webhooks/gupshup'
      : config.WHATSAPP_PROVIDER === 'openwa' ? '/webhooks/openwa' : '/webhooks/whatsapp',
  }));

  app.get('/healthz', (c) => c.json({
    ok: true,
    environment: config.ENVIRONMENT,
    providerMode: config.PROVIDER_MODE,
    whatsappProvider: config.WHATSAPP_PROVIDER,
    sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
  }));

  function authorized(c: { req: { header: (name: string) => string | undefined } }): boolean {
    return config.ADMIN_OPERATIONS_TOKEN.length > 0
      && c.req.header('x-admin-token') === config.ADMIN_OPERATIONS_TOKEN;
  }

  app.get('/readyz', async (c) => {
    if (!authorized(c)) return c.text('Forbidden', 403);
    try {
      await pool.query('SELECT 1');
      return c.json({ ready: true, migrations: await migrationVersions(pool) });
    } catch {
      return c.json({ ready: false }, 503);
    }
  });

  app.get('/metrics', (c) => {
    if (!authorized(c)) return c.text('Forbidden', 403);
    // Counts and error codes only: no PII, identifiers or payload content.
    return c.json(snapshot());
  });

  function safePayloadShape(payload: unknown): { eventType: string; subType: string; topKeys: string } {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return { eventType: 'non_object', subType: 'none', topKeys: '' };
    }
    const rec = payload as Record<string, unknown>;
    const eventType = typeof rec['type'] === 'string' ? rec['type'].slice(0, 32) : 'missing';
    const inner = rec['payload'];
    const subType = typeof inner === 'object' && inner !== null && !Array.isArray(inner)
      && typeof (inner as Record<string, unknown>)['type'] === 'string'
      ? String((inner as Record<string, unknown>)['type']).slice(0, 32)
      : 'none';
    const topKeys = Object.keys(rec).slice(0, 10).sort().join(',');
    return { eventType, subType, topKeys };
  }

  function logGupshup(line: string): void {
    // Strictly non-sensitive metadata only: no text, phone numbers, headers, or secrets.
    console.log(`[gupshup-webhook] ${new Date().toISOString()} ${line}`);
  }

  function logOpenWa(line: string): void {
    // Strictly non-sensitive metadata only: no text, chat ids, headers, or secrets.
    console.log(`[openwa-webhook] ${new Date().toISOString()} ${line}`);
  }

  function safeOpenWaEvent(payload: unknown): string {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return 'missing';
    const event = (payload as Record<string, unknown>)['event'];
    return typeof event === 'string' ? event.slice(0, 64) : 'missing';
  }

  // --- Gupshup WhatsApp Webhook (optional fallback) ---
  app.get('/webhooks/gupshup', (c) => {
    const started = Date.now();
    if (!verifyGupshupWebhookToken(
      config.GUPSHUP_WEBHOOK_TOKEN,
      c.req.query('token'),
      c.req.header('x-gupshup-webhook-token'),
    )) {
      increment('webhook.gupshup.rejected');
      increment('webhook.gupshup.rejected.token');
      logGupshup(`method=GET status=403 reason=TOKEN_MISMATCH ms=${Date.now() - started}`);
      return c.text('Forbidden', 403);
    }
    increment('webhook.gupshup.probe');
    logGupshup(`method=GET status=200 reason=PROBE_OK ms=${Date.now() - started}`);
    return c.text('OK');
  });

  app.post('/webhooks/gupshup', async (c) => {
    const started = Date.now();
    if (!verifyGupshupWebhookToken(
      config.GUPSHUP_WEBHOOK_TOKEN,
      c.req.query('token'),
      c.req.header('x-gupshup-webhook-token'),
    )) {
      increment('webhook.gupshup.rejected');
      increment('webhook.gupshup.rejected.token');
      logGupshup(`method=POST status=403 reason=TOKEN_MISMATCH ms=${Date.now() - started}`);
      return c.text('Forbidden', 403);
    }

    const rawText = (await c.req.text()).trim();
    // Gupshup dashboard callback verification may send an empty body or `{}` probe.
    if (rawText.length === 0 || rawText === '{}') {
      increment('webhook.gupshup.probe');
      logGupshup(`method=POST status=200 reason=EMPTY_PROBE ms=${Date.now() - started}`);
      return c.text('');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      increment('webhook.gupshup.bad_request');
      logGupshup(`method=POST status=400 reason=BAD_JSON ms=${Date.now() - started}`);
      return c.text('Bad request', 400);
    }

    const shape = safePayloadShape(payload);
    const normalized = normalizeGupshupWebhook(payload, {
      ...(config.GUPSHUP_APP_NAME.length > 0 ? { appName: config.GUPSHUP_APP_NAME } : {}),
    });
    if (!normalized.accepted) {
      increment('webhook.gupshup.rejected');
      const status = normalized.reason === 'WRONG_APP' ? 403 : 400;
      increment(normalized.reason === 'WRONG_APP'
        ? 'webhook.gupshup.rejected.wrong_app'
        : 'webhook.gupshup.rejected.invalid_payload');
      logGupshup(
        `method=POST status=${status} reason=${normalized.reason ?? 'REJECTED'}`
        + ` eventType=${shape.eventType} subType=${shape.subType} topKeys=${shape.topKeys}`
        + ` ms=${Date.now() - started}`,
      );
      return c.text(status === 403 ? 'Forbidden' : 'Bad request', status);
    }
    increment('webhook.gupshup.accepted');
    increment(`webhook.gupshup.event.${shape.eventType}`);

    let persisted = 0;
    const outcomes: string[] = [];
    for (const event of normalized.events) {
      if (event.kind === 'status') {
        const updated = await applyProviderStatus(pool, event.statusId, event.status);
        outcomes.push(`status:${event.status}:${updated ? 'updated' : 'noop'}`);
      } else {
        const res = await handleInboundMessage(pool, {
          waHmacKey,
          passportHmacKey: waHmacKey,
          fieldKey,
          keyVersion: config.KEY_VERSION,
          tokenKey: fieldKey,
          adminAllowlist,
          sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
          reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
          tempRetentionDays: config.TEMP_RETENTION_DAYS,
          now: clock(),
        }, event);
        if (res.accepted) persisted += 1;
        outcomes.push(`msg:${event.type}:${res.kind}`);
      }
    }
    logGupshup(
      `method=POST status=200 reason=OK eventType=${shape.eventType} subType=${shape.subType}`
      + ` events=${normalized.events.length} persisted=${persisted}`
      + (outcomes.length > 0 ? ` outcomes=${outcomes.join(',')}` : '')
      + ` ms=${Date.now() - started}`,
    );
    // Fast 200 ACK immediately after durable PostgreSQL commit.
    return c.text('');
  });

  // --- OpenWA self-hosted WhatsApp gateway (primary channel — POST /webhooks/openwa) ---
  app.get('/webhooks/openwa', (c) => c.text('OK'));

  app.post('/webhooks/openwa', async (c) => {
    const started = Date.now();
    const raw = Buffer.from(await c.req.arrayBuffer());
    if (!verifyOpenWaWebhookSignature(
      raw,
      c.req.header('x-openwa-signature'),
      config.OPENWA_WEBHOOK_SECRET,
    )) {
      increment('webhook.openwa.rejected');
      increment('webhook.openwa.rejected.signature');
      logOpenWa(`method=POST status=403 reason=SIGNATURE_MISMATCH ms=${Date.now() - started}`);
      return c.text('Forbidden', 403);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      increment('webhook.openwa.bad_request');
      logOpenWa(`method=POST status=400 reason=BAD_JSON ms=${Date.now() - started}`);
      return c.text('Bad request', 400);
    }

    const eventName = safeOpenWaEvent(payload);
    const normalized = normalizeOpenWaWebhook(payload, {
      ...(config.OPENWA_SESSION_ID.length > 0 ? { sessionId: config.OPENWA_SESSION_ID } : {}),
    });
    if (!normalized.accepted) {
      increment('webhook.openwa.rejected');
      const status = normalized.reason === 'WRONG_SESSION' ? 403 : 400;
      increment(normalized.reason === 'WRONG_SESSION'
        ? 'webhook.openwa.rejected.wrong_session'
        : 'webhook.openwa.rejected.invalid_payload');
      logOpenWa(
        `method=POST status=${status} reason=${normalized.reason ?? 'REJECTED'}`
        + ` event=${eventName} ms=${Date.now() - started}`,
      );
      return c.text(status === 403 ? 'Forbidden' : 'Bad request', status);
    }
    increment('webhook.openwa.accepted');
    increment(`webhook.openwa.event.${eventName}`);

    let persisted = 0;
    const outcomes: string[] = [];
    for (const event of normalized.events) {
      if (event.kind === 'status') {
        const updated = await applyProviderStatus(pool, event.statusId, event.status);
        outcomes.push(`status:${event.status}:${updated ? 'updated' : 'noop'}`);
      } else {
        const res = await handleInboundMessage(pool, {
          waHmacKey,
          passportHmacKey: waHmacKey,
          fieldKey,
          keyVersion: config.KEY_VERSION,
          tokenKey: fieldKey,
          adminAllowlist,
          sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
          reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
          tempRetentionDays: config.TEMP_RETENTION_DAYS,
          now: clock(),
        }, event);
        if (res.accepted) persisted += 1;
        outcomes.push(`msg:${event.type}:${res.kind}`);
      }
    }
    logOpenWa(
      `method=POST status=200 reason=OK event=${eventName}`
      + (normalized.ignoredEvent !== undefined ? ` ignored=${normalized.ignoredEvent}` : '')
      + ` events=${normalized.events.length} persisted=${persisted}`
      + (outcomes.length > 0 ? ` outcomes=${outcomes.join(',')}` : '')
      + ` ms=${Date.now() - started}`,
    );
    return c.text('');
  });

  // --- Meta WhatsApp Cloud API Webhook (optional fallback) ---
  app.get('/webhooks/whatsapp', (c) => {
    const mode = c.req.query('hub.mode');
    const token = c.req.query('hub.verify_token');
    const challenge = c.req.query('hub.challenge') ?? '';
    if (mode === 'subscribe' && token === config.META_VERIFY_TOKEN) return c.text(challenge);
    return c.text('Forbidden', 403);
  });

  app.post('/webhooks/whatsapp', async (c) => {
    const raw = Buffer.from(await c.req.arrayBuffer());
    if (!verifyWebhookSignature(raw, c.req.header('x-hub-signature-256'), config.META_APP_SECRET)) {
      increment('webhook.rejected');
      return c.text('Forbidden', 403);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      return c.text('Bad request', 400);
    }
    const normalized = normalizeWebhook(payload, {
      wabaId: config.META_WABA_ID,
      phoneNumberId: config.META_PHONE_NUMBER_ID,
    });
    if (!normalized.accepted) {
      increment('webhook.rejected');
      return c.text('Forbidden', 403);
    }
    increment('webhook.accepted');

    for (const event of normalized.events) {
      if (event.kind === 'status') {
        await applyProviderStatus(pool, event.statusId, event.status);
      } else {
        await handleInboundMessage(pool, {
          waHmacKey,
          passportHmacKey: waHmacKey,
          fieldKey,
          keyVersion: config.KEY_VERSION,
          tokenKey: fieldKey,
          adminAllowlist,
          sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
          reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
          tempRetentionDays: config.TEMP_RETENTION_DAYS,
          now: clock(),
        }, event);
      }
    }
    return c.text('');
  });

  return app;
}
