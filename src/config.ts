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

  // Meta WhatsApp Cloud API (text, interactive buttons & templates only — no media)
  META_BASE_URL: z.string().default('https://graph.facebook.com'),
  META_GRAPH_VERSION: z.string().default('v21.0'),
  META_APP_SECRET: z.string().default(''),
  META_ACCESS_TOKEN: z.string().default(''),
  META_WABA_ID: z.string().default(''),
  META_PHONE_NUMBER_ID: z.string().default(''),
  META_VERIFY_TOKEN: z.string().default(''),

  // Cloudflare Pages Magic-Link Upload Portal & Admin Web Dashboard
  PORTAL_BASE_URL: z.string().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_DOMAIN: z.string().default(''),
  COOKIE_SECURE: truthy.default(false),
  UPLOAD_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  ADMIN_SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24),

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
  if (config.PROVIDER_MODE === 'live' && !config.LIVE_MESSAGING_ONLY && config.DIRECT_SENSITIVE_MEDIA_ENABLED
      && (config.SCANNER_MODE !== 'native' || !config.SCANNER_SOCKET_PATH.startsWith('/'))) {
    ctx.addIssue({ code: 'custom', message: 'LIVE_INTAKE_REQUIRES_ISOLATED_NATIVE_SCANNER' });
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
