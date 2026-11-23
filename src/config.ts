import { z } from 'zod';

const truthy = z.enum(['true', 'false']).transform((value) => value === 'true');

export const configSchema = z.object({
  ENVIRONMENT: z.string().min(1).default('local'),
  PROVIDER_MODE: z.enum(['mock', 'live']).default('mock'),
  SCANNER_MODE: z.enum(['mock', 'native']).default('mock'),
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
  MAX_PAGES: z.coerce.number().int().positive().default(15),
  MAX_RETRIES: z.coerce.number().int().nonnegative().default(5),
  MONTHLY_BUDGET: z.coerce.number().nonnegative().default(0),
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
  OPENWA_API_KEY: z.string().default(''),
  OPENWA_SESSION_ID: z.string().default(''),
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
  DRIVE_ROOT_OWN: z.string().default(''),

  // Operations
  ADMIN_WA_ALLOWLIST: z.string().default(''),
  ADMIN_OPERATIONS_TOKEN: z.string().default(''),
  SERVICE_WINDOW_HOURS: z.coerce.number().int().positive().default(24),
  APPROVED_TEMPLATES: z.string().default('STATUS,MISSING_LIST,OWNER_ASSIGNMENT,REMINDER'),
  BACKUP_DESTINATION: z.string().default('./data/backups'),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return configSchema.parse(env);
}

export function parseCsv(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter((item) => item.length > 0);
}
