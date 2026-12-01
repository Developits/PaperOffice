import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { RefreshTokenProvider } from '../src/adapters/google-auth.js';
import { DriveRestAdapter } from '../src/adapters/drive-rest.js';
import { SheetsRestAdapter } from '../src/adapters/sheets-rest.js';
import { runSandboxCleanup } from '../src/runtime/sandbox-cleanup.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const args = process.argv.slice(2);
const readFlag = (name: string): string | undefined => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};

const spreadsheetId = readFlag('--spreadsheet-id');
const tab = readFlag('--tab') ?? '';
const driveIdsRaw = readFlag('--drive-ids') ?? '';
const rowsRaw = readFlag('--rows') ?? '';
const apply = args.includes('--apply');
const confirm = args.includes('--confirm-sandbox-cleanup');

if (!spreadsheetId || !tab) {
  console.error('Usage: tsx scripts/sandbox-cleanup.ts --spreadsheet-id <id> --tab <DEMO_TAB> [--drive-ids id1,id2] [--rows 2,3] [--apply --confirm-sandbox-cleanup]');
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

const drive = new DriveRestAdapter({ baseUrl: 'https://www.googleapis.com/drive/v3', tokens });
const sheets = new SheetsRestAdapter({ baseUrl: 'https://sheets.googleapis.com/v4', spreadsheetId, tab, tokens });

const driveIds = driveIdsRaw.split(',').map((s) => s.trim()).filter(Boolean);
const sheetRowNumbers = rowsRaw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));

const report = await runSandboxCleanup({
  drive,
  sheets,
  tabName: tab,
  driveIds,
  sheetRowNumbers,
  dryRun: !apply,
  confirmSandboxCleanup: confirm,
});

console.log(JSON.stringify(report, null, 2));
if (apply && !report.verified) process.exit(1);
