import type { DrivePort, SheetsPort } from '../adapters/google-port.js';

export interface SandboxCleanupInput {
  readonly drive: DrivePort;
  readonly sheets: SheetsPort;
  readonly tabName: string;
  readonly spreadsheetTitle?: string;
  readonly driveIds: readonly string[];
  readonly sheetRowNumbers: readonly number[];
  readonly dryRun?: boolean;
  readonly confirmSandboxCleanup?: boolean;
}

export interface SandboxCleanupReport {
  readonly mode: 'dry-run' | 'apply';
  readonly tabName: string;
  readonly driveResults: ReadonlyArray<{ id: string; action: string; verifiedGone: boolean }>;
  readonly sheetResults: ReadonlyArray<{ rowNumber: number; action: string; verifiedCleared: boolean }>;
  readonly verified: boolean;
}

export async function runSandboxCleanup(input: SandboxCleanupInput): Promise<SandboxCleanupReport> {
  const sandboxMarked = /(DEMO|SANDBOX)/i.test(input.tabName)
    || (input.spreadsheetTitle !== undefined && /(DEMO|SANDBOX)/i.test(input.spreadsheetTitle));
  if (!sandboxMarked) {
    throw new Error('SANDBOX_TAB_NAME_REQUIRED');
  }
  for (const row of input.sheetRowNumbers) {
    if (!Number.isSafeInteger(row) || row < 2) throw new Error('INVALID_ROW_NUMBER');
  }

  const dryRun = input.dryRun !== false;
  if (!dryRun && input.confirmSandboxCleanup !== true) {
    throw new Error('SANDBOX_CLEANUP_CONFIRMATION_REQUIRED');
  }

  const driveResults: Array<{ id: string; action: string; verifiedGone: boolean }> = [];
  for (const id of input.driveIds) {
    if (dryRun) {
      const existing = await input.drive.get(id);
      driveResults.push({ id, action: existing ? 'would_trash' : 'missing', verifiedGone: existing === null });
    } else {
      if (!input.drive.trash) throw new Error('DRIVE_TRASH_UNSUPPORTED');
      const trashed = await input.drive.trash(id);
      const after = await input.drive.get(id);
      driveResults.push({
        id,
        action: trashed ? 'trashed' : 'not_found',
        verifiedGone: after === null,
      });
    }
  }

  const sheetResults: Array<{ rowNumber: number; action: string; verifiedCleared: boolean }> = [];
  for (const rowNumber of input.sheetRowNumbers) {
    if (dryRun) {
      const existing = await input.sheets.readRow(rowNumber);
      sheetResults.push({
        rowNumber,
        action: existing !== null && existing.size > 0 ? 'would_clear' : 'already_empty',
        verifiedCleared: existing === null || existing.size === 0,
      });
    } else {
      if (!input.sheets.clearRow) throw new Error('SHEETS_CLEAR_ROW_UNSUPPORTED');
      await input.sheets.clearRow(rowNumber);
      const after = await input.sheets.readRow(rowNumber);
      sheetResults.push({
        rowNumber,
        action: 'cleared',
        verifiedCleared: after === null || after.size === 0,
      });
    }
  }

  const verified = !dryRun
    && driveResults.every((r) => r.verifiedGone)
    && sheetResults.every((r) => r.verifiedCleared);

  return {
    mode: dryRun ? 'dry-run' : 'apply',
    tabName: input.tabName,
    driveResults,
    sheetResults,
    verified,
  };
}
