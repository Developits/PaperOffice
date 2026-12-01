import { describe, expect, it } from 'vitest';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { runSandboxCleanup } from '../../src/runtime/sandbox-cleanup.js';

describe('P5.6 sandbox cleanup', () => {
  it('refuses non-sandbox/non-demo tab names and unconfirmed apply runs', async () => {
    const drive = new MockDriveAdapter();
    const sheets = new MockSheetsAdapter();
    await expect(runSandboxCleanup({
      drive,
      sheets,
      tabName: 'Information',
      spreadsheetTitle: 'Production 2027 Database',
      driveIds: ['id-1'],
      sheetRowNumbers: [2],
      dryRun: true,
    })).rejects.toThrow('SANDBOX_TAB_NAME_REQUIRED');

    const byTitle = await runSandboxCleanup({
      drive,
      sheets,
      tabName: 'GENUINE PROVIDER ACCEPTANCE V1',
      spreadsheetTitle: 'PaperOffice DEMO — synthetic workflow Own',
      driveIds: [],
      sheetRowNumbers: [],
      dryRun: true,
    });
    expect(byTitle.mode).toBe('dry-run');

    await expect(runSandboxCleanup({
      drive,
      sheets,
      tabName: 'PILLAR 3 PILOT WORKER V1 DEMO',
      driveIds: ['id-1'],
      sheetRowNumbers: [2],
      dryRun: false,
      confirmSandboxCleanup: false,
    })).rejects.toThrow('SANDBOX_CLEANUP_CONFIRMATION_REQUIRED');
  });

  it('supports dry-run inspection and verified apply cleanup with readback', async () => {
    const drive = new MockDriveAdapter();
    const sheets = new MockSheetsAdapter();
    const folderId = await drive.resolveFolder('Own/ITA/MASTER/stu-1', 'root-own');
    const fileId = await drive.generateId();
    await drive.upload(fileId, 'Passport.pdf', folderId, 100);
    await sheets.updateCells(2, { 'Student UUID': 'stu-1', 'Full Name': 'Synthetic Student' });

    const dry = await runSandboxCleanup({
      drive,
      sheets,
      tabName: 'SANDBOX_TEST_TAB',
      driveIds: [fileId, folderId],
      sheetRowNumbers: [2],
      dryRun: true,
    });
    expect(dry.mode).toBe('dry-run');
    expect(dry.verified).toBe(false);
    expect(await drive.get(fileId)).not.toBeNull();
    expect(await sheets.readRow(2)).not.toBeNull();

    const applied = await runSandboxCleanup({
      drive,
      sheets,
      tabName: 'SANDBOX_TEST_TAB',
      driveIds: [fileId, folderId],
      sheetRowNumbers: [2],
      dryRun: false,
      confirmSandboxCleanup: true,
    });
    expect(applied.mode).toBe('apply');
    expect(applied.verified).toBe(true);
    expect(await drive.get(fileId)).toBeNull();
    expect(await sheets.readRow(2)).toBeNull();
  });
});
