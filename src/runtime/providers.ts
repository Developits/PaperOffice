import { readFile } from 'node:fs/promises';
import type { Config } from '../config.js';
import { parseCsv } from '../config.js';
import { disabledMedia, disabledOcr, disabledAi, disabledDrive, disabledSheets } from './disabled.js';
import type { WhatsAppGateway } from '../adapters/whatsapp.js';
import { RecordingWhatsappGateway } from '../adapters/whatsapp.js';
import { GupshupWhatsappGateway } from '../adapters/gupshup-rest.js';
import { OpenWaWhatsappGateway } from '../adapters/openwa-rest.js';
import { OpenWaDeveloperMediaProvider, OpenWaV5MediaProvider } from '../adapters/openwa-developer-media.js';
import { MetaWhatsappGateway } from '../adapters/whatsapp-rest.js';
import type { MediaProvider } from '../adapters/media.js';
import { MockMediaProvider } from '../adapters/media.js';
import type { OcrProvider } from '../adapters/document-ai.js';
import { MockDocumentAi } from '../adapters/document-ai.js';
import { DocumentAiRest } from '../adapters/document-ai-rest.js';
import type { ExtractionProvider } from '../adapters/vertex-ai.js';
import { MockVertexAi } from '../adapters/vertex-ai.js';
import { VertexAiRest, vertexEndpoint } from '../adapters/vertex-ai-rest.js';
import type { DrivePort, SheetsPort } from '../adapters/google-port.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../adapters/google.mock.js';
import { DriveRestAdapter } from '../adapters/drive-rest.js';
import { SheetsRestAdapter } from '../adapters/sheets-rest.js';
import { buildOwnerSheets, type OwnerSheets } from './owner-sheets.js';
import {
  loadServiceAccountProvider, RefreshTokenProvider, type TokenProvider,
} from '../adapters/google-auth.js';
import type { StagingStorage } from '../adapters/storage.js';
import { EncryptedFilesystemStorage } from '../adapters/storage.encrypted.js';
import type { FileScanner } from '../security/scanner.js';
import { IsolatedScanner } from '../security/isolated-scanner.js';
import { NativeScanner } from '../security/scanner.js';
import { MockScanner } from '../security/scanner.mock.js';
import type { Pool } from 'pg';
import { FinancialGuard } from '../security/financial-guard.js';

export interface RuntimeProviders {
  readonly ownerSheets?: OwnerSheets;
  readonly whatsapp: WhatsAppGateway;
  readonly media: MediaProvider;
  readonly ocr: OcrProvider;
  readonly ai: ExtractionProvider;
  readonly drive: DrivePort;
  readonly sheets: SheetsPort;
  readonly scanner: FileScanner;
  readonly storage: StagingStorage;
}

const CLOUD_SCOPES = ['https://www.googleapis.com/auth/cloud-platform'] as const;
const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

export async function buildRuntimeProviders(config: Config, pool?: Pool): Promise<RuntimeProviders> {
  const storage = new EncryptedFilesystemStorage(config.TEMP_STORAGE_ROOT);
  const scanner: FileScanner = config.SCANNER_MODE === 'native'
    ? (config.SCANNER_SOCKET_PATH
      ? new IsolatedScanner({ socketPath: config.SCANNER_SOCKET_PATH, maxBytes: config.MAX_FILE_BYTES, maxPages: config.MAX_PAGES })
      : new NativeScanner({ maxBytes: config.MAX_FILE_BYTES, maxPages: config.MAX_PAGES }))
    : new MockScanner();

  if (config.PROVIDER_MODE !== 'live') {
    return {
      whatsapp: new RecordingWhatsappGateway(),
      media: new MockMediaProvider(),
      ocr: new MockDocumentAi(config.DOCUMENT_AI_LOCATION),
      ai: new MockVertexAi(),
      drive: new MockDriveAdapter(),
      sheets: new MockSheetsAdapter(),
      scanner,
      storage,
    };
  }

  let whatsapp: WhatsAppGateway;
  let media: MediaProvider;
  if (config.WHATSAPP_PROVIDER === 'openwa') {
    if (config.OPENWA_API_KEY.length === 0 || config.OPENWA_SESSION_ID.length === 0) {
      throw new Error('OPENWA_API_KEY_AND_SESSION_ID_REQUIRED_FOR_LIVE_MODE');
    }
    const openwa = new OpenWaWhatsappGateway({
      baseUrl: config.OPENWA_BASE_URL,
      apiKey: config.OPENWA_API_KEY,
      sessionId: config.OPENWA_SESSION_ID,
      timeoutMs: config.OPENWA_TIMEOUT_MS,
    });
    whatsapp = openwa;
    media = config.OPENWA_MEDIA_MODE === 'production-v5'
      ? new OpenWaV5MediaProvider({
        baseUrl: config.OPENWA_BASE_URL,
        apiKey: config.OPENWA_API_KEY,
        sessionId: config.OPENWA_SESSION_ID,
        timeoutMs: config.OPENWA_TIMEOUT_MS,
        ...(config.LIVE_PILOT_WA_ALLOWLIST
          ? { allowedChatIds: parseCsv(config.LIVE_PILOT_WA_ALLOWLIST).map((phone) => `${phone}@c.us`) }
          : {}),
      })
      : openwa;
  } else if (config.WHATSAPP_PROVIDER === 'gupshup') {
    const allowedHosts = parseCsv(config.GUPSHUP_ALLOWED_MEDIA_HOSTS);
    const gupshup = new GupshupWhatsappGateway({
      baseUrl: config.GUPSHUP_BASE_URL,
      apiKey: config.GUPSHUP_API_KEY,
      appName: config.GUPSHUP_APP_NAME,
      sourceNumber: config.GUPSHUP_SOURCE_NUMBER,
      allowedMediaHosts: allowedHosts.length > 0 ? allowedHosts : ['filemanager.gupshup.io'],
    });
    whatsapp = gupshup;
    media = gupshup;
  } else {
    const allowedHosts = parseCsv(config.META_ALLOWED_DOWNLOAD_HOSTS);
    const meta = new MetaWhatsappGateway({
      baseUrl: config.META_BASE_URL,
      graphVersion: config.META_GRAPH_VERSION,
      phoneNumberId: config.META_PHONE_NUMBER_ID,
      accessToken: config.META_ACCESS_TOKEN,
      allowedDownloadHosts: allowedHosts.length > 0
        ? allowedHosts
        : ['graph.facebook.com', 'lookaside.fbsbx.com'],
    });
    whatsapp = meta;
    media = meta;
  }

  if (config.LIVE_MESSAGING_ONLY) {
    return { whatsapp, media: disabledMedia, ocr: disabledOcr, ai: disabledAi,
      drive: disabledDrive, sheets: disabledSheets, scanner, storage };
  }

  if (config.OPENWA_MEDIA_MODE === 'developer-staging') {
    media = new OpenWaDeveloperMediaProvider({
      baseUrl: config.OPENWA_BASE_URL, apiKey: config.OPENWA_API_KEY,
      sessionId: config.OPENWA_SESSION_ID, timeoutMs: config.OPENWA_TIMEOUT_MS,
      allowedChatIds: parseCsv(config.LIVE_PILOT_WA_ALLOWLIST).map((phone) => `${phone}@c.us`),
    });
    return { whatsapp, media, ocr: disabledOcr, ai: disabledAi,
      drive: disabledDrive, sheets: disabledSheets, scanner, storage };
  }

  if (config.GOOGLE_APPLICATION_CREDENTIALS_FILE.length === 0) {
    throw new Error('GOOGLE_APPLICATION_CREDENTIALS_FILE_REQUIRED_FOR_LIVE_MODE');
  }
  // No mode switch can downgrade full-live paid paths to monthly-only accounting.
  if (!config.PAID_RUN_AUTHORIZATION_ID) throw new Error('FINANCIAL_RUN_REQUIRED');
  if (!pool) throw new Error('FINANCIAL_DATABASE_REQUIRED');
  const financialGuard = new FinancialGuard(pool, JSON.parse(config.PAID_TRUSTED_QUOTES_JSON), config.PAID_MONTHLY_EUR_CENTS, config.PAID_RUN_AUTHORIZATION_ID);
  const cloudTokens = await loadServiceAccountProvider(
    config.GOOGLE_APPLICATION_CREDENTIALS_FILE,
    CLOUD_SCOPES,
  );

  let workspaceTokens: TokenProvider;
  if (config.GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE.length > 0) {
    const refreshToken = (await readFile(config.GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE, 'utf8')).trim();
    workspaceTokens = new RefreshTokenProvider({
      tokenUrl: 'https://oauth2.googleapis.com/token',
      clientId: config.GOOGLE_WORKSPACE_CLIENT_ID,
      clientSecret: config.GOOGLE_WORKSPACE_CLIENT_SECRET,
      refreshToken,
    });
  } else {
    workspaceTokens = await loadServiceAccountProvider(
      config.GOOGLE_APPLICATION_CREDENTIALS_FILE,
      WORKSPACE_SCOPES,
    );
  }

  const docAiBase = `https://${config.DOCUMENT_AI_LOCATION}-documentai.googleapis.com`;
  const ocr = new DocumentAiRest({
    financialGuard,
    preflightScanner: scanner,
    baseUrl: docAiBase,
    projectId: config.GCP_PROJECT_ID,
    location: config.DOCUMENT_AI_LOCATION,
    processorId: config.DOCUMENT_AI_PROCESSOR_ID,
    ...(config.DOCUMENT_AI_PROCESSOR_VERSION.length > 0
      ? { processorVersion: config.DOCUMENT_AI_PROCESSOR_VERSION }
      : {}),
    tokens: cloudTokens,
    maxBytes: config.MAX_FILE_BYTES,
    maxPages: config.MAX_PAGES,
  });

  const vertexBase = vertexEndpoint(config.VERTEX_LOCATION);
  const ai = new VertexAiRest({
    financialGuard,
    maxOutputTokens: config.VERTEX_MAX_OUTPUT_TOKENS,
    baseUrl: vertexBase,
    projectId: config.GCP_PROJECT_ID,
    location: config.VERTEX_LOCATION,
    modelId: config.VERTEX_MODEL_ID,
    tokens: cloudTokens,
  });

  const drive = new DriveRestAdapter({
    baseUrl: 'https://www.googleapis.com/drive/v3',
    uploadBaseUrl: 'https://www.googleapis.com',
    tokens: workspaceTokens,
  });

  const sheets = new SheetsRestAdapter({
    baseUrl: 'https://sheets.googleapis.com/v4',
    spreadsheetId: config.SHEETS_ID,
    tab: config.SHEETS_TAB,
    tokens: workspaceTokens,
  });

  const ownerSheets = buildOwnerSheets(config.OWNER_SHEETS_ROUTES_JSON, workspaceTokens);
  return { whatsapp, media, ocr, ai, drive, sheets, ownerSheets, scanner, storage };
}
