import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import type { Config } from './config.js';
import type { StagingStorage } from './adapters/storage.js';
import { verifyWebhookSignature } from './security/signature.js';
import { normalizeWebhook } from './conversation/webhook.js';
import { handleInboundMessage } from './conversation/messages.js';
import { applyProviderStatus } from './jobs/outbox.js';
import { detailedSnapshot, increment, snapshot } from './security/metrics.js';
import { evaluateAlerts } from './runtime/alerts.js';
import { migrationVersions } from './repositories/migrations.js';
import type { PortalEventBus } from './runtime/portal-events.js';
import { createPortalRoutes } from './routes/portal.js';
import { createAdminRoutes } from './routes/admin.js';

export interface AppDependencies {
  readonly config: Config;
  readonly pool: Pool;
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly storageKey?: Buffer;
  readonly storage?: StagingStorage;
  readonly eventBus?: PortalEventBus;
  readonly adminAllowlist: readonly string[];
  readonly now?: () => string;
}

export function createApp(deps: AppDependencies): Hono {
  const { config, pool, waHmacKey, fieldKey, adminAllowlist } = deps;
  const clock = deps.now ?? (() => new Date().toISOString());
  const app = new Hono();

  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    const allowed = config.CORS_ORIGIN.trim().replace(/\/+$/, '');
    if (origin && origin.trim().replace(/\/+$/, '') === allowed) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      c.header(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Category, X-Part-Code, X-Filename, X-Replaces-Document-Id, X-Admin-Token',
      );
      c.header('Vary', 'Origin');
    }
    if (c.req.method === 'OPTIONS') {
      return c.body(null, 204);
    }
    return next();
  });

  app.get('/', (c) => c.json({
    service: 'PaperOffice',
    ok: true,
    whatsappProvider: 'meta',
    webhook: '/webhooks/whatsapp',
    portal: config.PORTAL_BASE_URL,
  }));

  app.get('/healthz', (c) => c.json({
    ok: true,
    environment: config.ENVIRONMENT,
    providerMode: config.PROVIDER_MODE,
    whatsappProvider: 'meta',
    sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
  }));

  const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

  async function readBoundedBody(request: Request, maxBytes = MAX_WEBHOOK_BODY_BYTES): Promise<Buffer | null> {
    const contentLength = request.headers.get('content-length');
    if (contentLength !== null) {
      const declared = Number(contentLength);
      if (Number.isFinite(declared) && declared > maxBytes) return null;
    }
    if (request.body === null) return Buffer.alloc(0);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value === undefined) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  function authorized(c: { req: { header: (name: string) => string | undefined } }): boolean {
    const expected = config.ADMIN_OPERATIONS_TOKEN;
    const supplied = c.req.header('x-admin-token');
    if (expected.length === 0 || supplied === undefined) return false;
    const left = Buffer.from(expected, 'utf8');
    const right = Buffer.from(supplied, 'utf8');
    return left.length === right.length && timingSafeEqual(left, right);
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

  app.get('/metrics/detailed', (c) => {
    if (!authorized(c)) return c.text('Forbidden', 403);
    return c.json(detailedSnapshot());
  });

  app.get('/alerts', async (c) => {
    if (!authorized(c)) return c.text('Forbidden', 403);
    const report = await evaluateAlerts(pool, {
      stagingRoot: config.TEMP_STORAGE_ROOT,
      diskHighWatermark: config.DISK_HIGH_WATERMARK,
      monthlyBudgetCents: config.PAID_MONTHLY_EUR_CENTS,
    });
    return c.json(report, report.status === 'CRITICAL' ? 503 : 200);
  });

  if (deps.storage && deps.storageKey) {
    app.route('/api/portal', createPortalRoutes({
      config,
      pool,
      storage: deps.storage,
      storageKey: deps.storageKey,
      fieldKey,
      tokenKey: fieldKey,
      ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
      now: clock,
    }));
  }

  app.route('/api/admin', createAdminRoutes({
    config,
    pool,
    waHmacKey,
    fieldKey,
    tokenKey: fieldKey,
    adminAllowlist,
    now: clock,
  }));

  // --- Meta WhatsApp Cloud API Webhook (text, interactive buttons & templates only) ---
  {
    const configured = (value: string): boolean => value.trim().length > 0 && value.trim() !== 'replace_me';
    const tokenMatches = (expected: string, supplied: string | undefined): boolean => {
      if (!configured(expected) || supplied === undefined) return false;
      const left = Buffer.from(expected, 'utf8');
      const right = Buffer.from(supplied, 'utf8');
      return left.length === right.length && timingSafeEqual(left, right);
    };
    app.get('/webhooks/whatsapp', (c) => {
      const mode = c.req.query('hub.mode');
      const token = c.req.query('hub.verify_token');
      const challenge = c.req.query('hub.challenge') ?? '';
      if (mode === 'subscribe' && tokenMatches(config.META_VERIFY_TOKEN, token)) {
        if (challenge.length > 256) return c.text('Bad request', 400);
        c.header('x-content-type-options', 'nosniff');
        return c.text(challenge);
      }
      return c.text('Forbidden', 403);
    });

    app.post('/webhooks/whatsapp', async (c) => {
      const raw = await readBoundedBody(c.req.raw);
      if (raw === null) {
        increment('webhook.rejected');
        increment('webhook.rejected.oversize');
        return c.text('Payload too large', 413);
      }
      if (!configured(config.META_WABA_ID) || !configured(config.META_PHONE_NUMBER_ID)
        || !verifyWebhookSignature(raw, c.req.header('x-hub-signature-256'), config.META_APP_SECRET)) {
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
          await applyProviderStatus(pool, event.statusId, event.status, { fieldKey, livePilotWaAllowlist: config.LIVE_PILOT_WA_ALLOWLIST });
        } else {
          await handleInboundMessage(pool, {
            livePilotWaAllowlist: config.LIVE_PILOT_WA_ALLOWLIST,
            waHmacKey,
            passportHmacKey: waHmacKey,
            fieldKey,
            keyVersion: config.KEY_VERSION,
            tokenKey: fieldKey,
            adminAllowlist,
            sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
            reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
            tempRetentionDays: config.TEMP_RETENTION_DAYS,
            portalBaseUrl: config.PORTAL_BASE_URL,
            uploadTokenTtlDays: config.UPLOAD_TOKEN_TTL_DAYS,
            now: clock(),
          }, event);
        }
      }
      return c.text('');
    });

  }

  return app;
}
