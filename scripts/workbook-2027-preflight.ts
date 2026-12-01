import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { RefreshTokenProvider } from '../src/adapters/google-auth.js';
import { SheetsRestAdapter } from '../src/adapters/sheets-rest.js';
import { preflightWorkbook2027 } from '../src/runtime/workbook-2027-preflight.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const args = process.argv.slice(2);
const readFlag = (name: string): string | undefined => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};

const spreadsheetId = readFlag('--spreadsheet-id');
const tab = readFlag('--tab') ?? 'Information';
const initBuHeader = args.includes('--init-bu-header');

if (!spreadsheetId) {
  console.error('Usage: tsx scripts/workbook-2027-preflight.ts --spreadsheet-id <id> [--tab Information] [--init-bu-header]');
  process.exit(2);
}

const config = loadConfig();
const refreshToken = (await readFile(config.GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE, 'utf8')).trim();
const tokens = new RefreshTokenProvider({
  tokenUrl: 'https://oauth2.googleapis.com/token',
  clientId: config.GOOGLE_WORKSPACE_CLIENT_ID,
  clientSecret: config.GOOGLE_WORKSPACE_CLIENT_SECRET,
  refreshToken,
});

const sheets = new SheetsRestAdapter({
  baseUrl: 'https://sheets.googleapis.com/v4',
  spreadsheetId,
  tab,
  tokens,
  schema: 'production-2027',
});

const report = await preflightWorkbook2027(sheets, { initBuHeader });
console.log(JSON.stringify(report, null, 2));
if (report.status === 'HEADER_MISMATCH' || report.duplicateGroupsCount > 0) {
  process.exit(1);
}
