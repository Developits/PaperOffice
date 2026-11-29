import { z } from 'zod';
import { parseLivePilotAllowlist } from './security/live-pilot.js';

const truthy = z.enum(['true', 'false']).transform((value) => value === 'true');

export const configSchema = z.object({
  ENVIRONMENT: z.string().min(1).default('local'),
  PROVIDER_MODE: z.enum(['mock', 'live']).default('mock'),
  LIVE_MESSAGING_ONLY: truthy.default(false),
  SCANNER_MODE: z.enum(['mock', 'native']).default('mock'),
  SCANNER_SOCKET_PATH: z.string().default(''),
  API_BIND_HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  PG_BOSS_SCHEMA: z.string().min(1).default('pgboss'),
  TEMP_STORAGE_ROOT: z.string().min(1).default('./data/staging'),
  TEMP_ENCRYPTION_KEY_FILE: z.string().min(1).default('./data/keys/temp.key'),
  FIELD_ENCRYPTION_KEY_FILE: z.string().min(1).default('./data/keys/field.key'),
  PASSPORT_HMAC_KEY_FILE: z.string().min(1).default('./data/keys/passport.key'),
  KEY_VERSION: z.coerce.number().int().positive().default(1),
  DIRECT_SENSITIVE_MEDIA_ENABLED: truthy.default(true),
  MAX_FILE_BYTES: z.coerce.number().int().positive().default(15_728_640),
  STAGING_GLOBAL_BYTES: z.coerce.number().int().positive().default(10 * 1024 ** 3),
  STAGING_GLOBAL_FILES: z.coerce.number().int().positive().default(10000),
  STAGING_CONTACT_BYTES: z.coerce.number().int().positive().default(128 * 1024 ** 2),
  STAGING_CONTACT_FILES: z.coerce.number().int().positive().default(32),
  STAGING_MIN_FREE_BYTES: z.coerce.number().int().nonnegative().default(64 * 1024 ** 2),
  MAX_PAGES: z.coerce.number().int().positive().default(15),
  MAX_RETRIES: z.coerce.number().int().nonnegative().default(5),
  MONTHLY_BUDGET: z.coerce.number().nonnegative().default(0),
  PAID_MONTHLY_EUR_CENTS: z.coerce.number().int().min(0).max(500).default(500),
  PAID_RUN_AUTHORIZATION_ID: z.union([z.literal(''), z.uuid()]).default(''),
  PAID_TRUSTED_QUOTES_JSON: z.string().default('[]'),
  VERTEX_MAX_OUTPUT_TOKENS: z.coerce.number().int().nonnegative().default(0),
  OCR_GLOBAL_CONCURRENCY: z.coerce.number().int().positive().default(3),
  SCAN_CONCURRENCY: z.coerce.number().int().positive().default(1),
  DISK_HIGH_WATERMARK: z.coerce.number().int().min(10).max(99).default(80),
  REVIEW_DEFER_SECONDS: z.coerce.number().int().positive().default(600),
  BATCH_QUIET_SECONDS: z.coerce.number().int().nonnegative().default(10),
  REMINDER_INTERVAL_HOURS: z.coerce.number().int().positive().default(72),
  TEMP_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  POST_SYNC_TEMP_RETENTION_HOURS: z.coerce.number().int().positive().default(24),

  // WhatsApp channel provider ('openwa' self-hosted primary; 'gupshup' and 'meta' optional)
  WHATSAPP_PROVIDER: z.enum(['gupshup', 'meta', 'openwa']).default('openwa'),

  // Gupshup WhatsApp API
  GUPSHUP_BASE_URL: z.string().default('https://api.gupshup.io'),
  GUPSHUP_API_KEY: z.string().default(''),
  GUPSHUP_APP_NAME: z.string().default(''),
  GUPSHUP_SOURCE_NUMBER: z.string().default(''),
  GUPSHUP_WEBHOOK_TOKEN: z.string().default(''),
  GUPSHUP_ALLOWED_MEDIA_HOSTS: z.string().default('filemanager.gupshup.io'),

  // OpenWA self-hosted WhatsApp gateway (unofficial WhatsApp Web session).
  // Webhook: POST /webhooks/openwa, signed with OPENWA_WEBHOOK_SECRET.
  OPENWA_BASE_URL: z.string().default('http://127.0.0.1:2785'),
  // 'disabled': media blocked; 'developer-staging': loopback allowlist intake only (no OCR/Drive);
  // 'production-v5': bounded v5 media download wired to full live OCR/AI/Drive/Sheets pipeline.
  OPENWA_MEDIA_MODE: z.enum(['disabled', 'developer-staging', 'production-v5']).default('disabled'),
  OPENWA_API_KEY: z.string().default(''),
  OPENWA_SESSION_ID: z.string().default(''),
  // Operator-managed evidence snapshot from authenticated provider phone/LID mapping.
  // Never populate from contact cards, message text, or event timing.
  OPENWA_VERIFIED_LID_BINDINGS: z.string().default('{}').transform((value, ctx) => {
    try {
      return z.record(z.string().regex(/^[0-9]+@lid$/), z.string().regex(/^[1-9][0-9]{1,14}$/)).parse(JSON.parse(value));
    } catch {
      ctx.addIssue({ code: 'custom', message: 'INVALID_OPENWA_VERIFIED_LID_BINDINGS' });
      return z.NEVER;
    }
  }),
  OPENWA_WEBHOOK_SECRET: z.string().default(''),
  OPENWA_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),

  // Meta WhatsApp Cloud API (optional fallback)
  META_BASE_URL: z.string().default('https://graph.facebook.com'),
  META_GRAPH_VERSION: z.string().default('v21.0'),
  META_APP_SECRET: z.string().default(''),
  META_ACCESS_TOKEN: z.string().default(''),
  META_WABA_ID: z.string().default(''),
  META_PHONE_NUMBER_ID: z.string().default(''),
  META_VERIFY_TOKEN: z.string().default(''),
  META_ALLOWED_DOWNLOAD_HOSTS: z.string().default('graph.facebook.com,lookaside.fbsbx.com'),

  // Google Cloud (Document AI + Vertex AI)
  GCP_PROJECT_ID: z.string().default(''),
  DOCUMENT_AI_LOCATION: z.string().default('eu'),
  DOCUMENT_AI_PROCESSOR_ID: z.string().default(''),
  DOCUMENT_AI_PROCESSOR_VERSION: z.string().default(''),
  VERTEX_LOCATION: z.string().default('asia-southeast1'),
  VERTEX_MODEL_ID: z.string().default('gemini-2.5-flash'),
  GOOGLE_APPLICATION_CREDENTIALS_FILE: z.string().default(''),

  // Google Workspace (Drive + Sheets)
  GOOGLE_WORKSPACE_CLIENT_ID: z.string().default(''),
  GOOGLE_WORKSPACE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE: z.string().default(''),
  SHEETS_ID: z.string().default(''),
  SHEETS_TAB: z.string().default('Students'),
  DRIVE_ROOT_MUKTER: z.string().default(''),
  OWNER_SHEETS_ROUTES_JSON: z.string().default('{}'),
  DRIVE_ROOT_OWN: z.string().default(''),

  // Operations
  LIVE_PILOT_WA_ALLOWLIST: z.string().default('').transform(parseLivePilotAllowlist),
  ADMIN_WA_ALLOWLIST: z.string().default(''),
  ADMIN_OPERATIONS_TOKEN: z.string().default(''),
  SERVICE_WINDOW_HOURS: z.coerce.number().int().positive().default(24),
  APPROVED_TEMPLATES: z.string().default('STATUS,MISSING_LIST,OWNER_ASSIGNMENT,REMINDER'),
  BACKUP_DESTINATION: z.string().default('./data/backups'),
  BACKUP_DRIVE_FOLDER_ID: z.string().default(''),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().positive().default(14),
}).superRefine((config, ctx) => {
  if (config.OPENWA_MEDIA_MODE === 'production-v5') {
    let privateHost = false;
    try {
      const base = new URL(config.OPENWA_BASE_URL);
      privateHost = base.protocol === 'http:'
        && (base.hostname === '127.0.0.1' || /^[a-z0-9][a-z0-9-]{0,62}$/.test(base.hostname))
        && !base.username && !base.password && base.pathname === '/' && !base.search && !base.hash;
    } catch { /* fail closed */ }
    if (config.PROVIDER_MODE !== 'live' || config.WHATSAPP_PROVIDER !== 'openwa'
        || config.LIVE_MESSAGING_ONLY || !config.DIRECT_SENSITIVE_MEDIA_ENABLED
        || config.SCANNER_MODE !== 'native' || !config.SCANNER_SOCKET_PATH.startsWith('/')
        || !config.OPENWA_API_KEY || !config.OPENWA_SESSION_ID || !config.OPENWA_WEBHOOK_SECRET || !privateHost) {
      ctx.addIssue({ code: 'custom', message: 'OPENWA_PRODUCTION_V5_REQUIRES_LIVE_OPENWA_PRIVATE_HOST_NATIVE_SCANNER_AND_SENSITIVE_INTAKE' });
    }
  }
  if (config.OPENWA_MEDIA_MODE === 'developer-staging') {
    let loopback = false;
    try {
      const base = new URL(config.OPENWA_BASE_URL);
      loopback = base.protocol === 'http:' && base.hostname === '127.0.0.1'
        && !base.username && !base.password && base.pathname === '/' && !base.search && !base.hash;
    } catch { /* fail closed */ }
    if (config.PROVIDER_MODE !== 'live' || config.WHATSAPP_PROVIDER !== 'openwa'
        || config.LIVE_MESSAGING_ONLY || !config.DIRECT_SENSITIVE_MEDIA_ENABLED
        || config.SCANNER_MODE !== 'native' || !config.SCANNER_SOCKET_PATH.startsWith('/')
        || !config.LIVE_PILOT_WA_ALLOWLIST || !config.LIVE_PILOT_WA_ALLOWLIST.split(',').every((phone) => /^[1-9][0-9]{6,14}$/.test(phone))
        || !config.OPENWA_API_KEY || !config.OPENWA_SESSION_ID || !config.OPENWA_WEBHOOK_SECRET || !loopback) {
      ctx.addIssue({ code: 'custom', message: 'OPENWA_DEVELOPER_STAGING_REQUIRES_LIVE_OPENWA_LOOPBACK_NATIVE_SENSITIVE_INTAKE_AND_ALLOWLIST' });
    }
  }
  if (config.PROVIDER_MODE === 'live' && !config.LIVE_MESSAGING_ONLY && config.DIRECT_SENSITIVE_MEDIA_ENABLED
      && (config.SCANNER_MODE !== 'native' || !config.SCANNER_SOCKET_PATH.startsWith('/'))) {
    ctx.addIssue({ code: 'custom', message: 'LIVE_INTAKE_REQUIRES_ISOLATED_NATIVE_SCANNER' });
  }
  if (Object.keys(config.OPENWA_VERIFIED_LID_BINDINGS).length > 0 && (
    !config.OPENWA_SESSION_ID || !config.LIVE_PILOT_WA_ALLOWLIST
    || Object.values(config.OPENWA_VERIFIED_LID_BINDINGS).some((phone) => !config.LIVE_PILOT_WA_ALLOWLIST.split(',').includes(phone))
  )) {
    ctx.addIssue({ code: 'custom', message: 'OPENWA_BINDINGS_REQUIRE_PINNED_SESSION_AND_APPROVED_PHONES' });
  }
  if (config.LIVE_MESSAGING_ONLY && (
    config.PROVIDER_MODE !== 'live' || config.DIRECT_SENSITIVE_MEDIA_ENABLED
    || !config.LIVE_PILOT_WA_ALLOWLIST || config.SCANNER_MODE !== 'native'
  )) {
    ctx.addIssue({ code: 'custom', message: 'LIVE_MESSAGING_ONLY_REQUIRES_LIVE_NATIVE_SCANNER_DISABLED_INTAKE_AND_ALLOWLIST' });
  }
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return configSchema.parse(env);
}

export function parseCsv(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter((item) => item.length > 0);
}
