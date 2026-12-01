import { z } from 'zod';
import type { TokenProvider } from '../adapters/google-auth.js';
import type { SheetsPort } from '../adapters/google-port.js';
import { SheetsRestAdapter } from '../adapters/sheets-rest.js';
import type { OwnerCode } from '../domain/owners.js';

export interface OwnerSheetDestination {
  readonly spreadsheetId: string;
  readonly sheetTabId: string;
  readonly sheets: SheetsPort;
}
export type OwnerSheets = Readonly<Record<OwnerCode, OwnerSheetDestination>>;
const exact = z.string().min(1).refine((value) => value === value.trim());
const destination = z.object({
  spreadsheetId: exact,
  tab: exact,
  schema: z.enum(['legacy', 'production-2027']).optional(),
}).strict();
const schema = z.object({ Own: destination, Mukter: destination }).strict()
  .refine((routes) => routes.Own.spreadsheetId !== routes.Mukter.spreadsheetId);

// Explicit owner-approved destinations only: never infer ownership from a source Sheet.
export function buildOwnerSheets(json: string, tokens: TokenProvider, baseUrl = 'https://sheets.googleapis.com/v4'): OwnerSheets {
  try {
    const config = schema.parse(JSON.parse(json));
    const build = (code: OwnerCode): OwnerSheetDestination => ({
      spreadsheetId: config[code].spreadsheetId, sheetTabId: config[code].tab,
      sheets: new SheetsRestAdapter({
        baseUrl,
        spreadsheetId: config[code].spreadsheetId,
        tab: config[code].tab,
        tokens,
        ...(config[code].schema !== undefined ? { schema: config[code].schema } : {}),
      }),
    });
    return { Own: build('Own'), Mukter: build('Mukter') };
  } catch { throw new Error('OWNER_SHEETS_CONFIGURATION_REQUIRED'); }
}
