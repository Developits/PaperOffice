import { expect, it } from 'vitest';
import { buildOwnerSheets } from '../../src/runtime/owner-sheets.js';
import { StaticTokenProvider } from '../../src/adapters/google-auth.js';

const tokens = new StaticTokenProvider('synthetic-only');
const config = JSON.stringify({ Own: { spreadsheetId: 'SYNTHETIC_OWN', tab: 'Synthetic Own' }, Mukter: { spreadsheetId: 'SYNTHETIC_MUKTER', tab: 'Synthetic Mukter' } });
it('requires both exact authoritative owner destinations without a shared/source fallback', () => {
  const routes = buildOwnerSheets(config, tokens);
  expect(routes.Own.spreadsheetId).toBe('SYNTHETIC_OWN');
  expect(routes.Mukter.spreadsheetId).toBe('SYNTHETIC_MUKTER');
  expect(routes.Own.sheetTabId).toBe('Synthetic Own');
  for (const invalid of ['{}', 'invalid', JSON.stringify({ Own: { spreadsheetId: 'same', tab: 'a' }, Mukter: { spreadsheetId: 'same', tab: 'b' } }), config.replace('SYNTHETIC_OWN', ''), config.replace('Own', 'Direct')]) {
    expect(() => buildOwnerSheets(invalid, tokens)).toThrow('OWNER_SHEETS_CONFIGURATION_REQUIRED');
  }
});
