import { describe, expect, it } from 'vitest';
import { reconcileCell, reconcileRow } from '../../src/conversation/reconcile.js';
import { isProtectedHeader } from '../../src/adapters/google.mock.js';

describe('three-way Sheets reconciliation', () => {
  it('imports a valid staff edit, writes a DB-only change and flags both-sided changes', () => {
    expect(reconcileCell({
      header: 'Email', base: 'old', sheet: 'new', database: 'old', isProtected: isProtectedHeader,
    })).toBe('IMPORT_SHEET');
    expect(reconcileCell({
      header: 'Email', base: 'old', sheet: 'old', database: 'db', isProtected: isProtectedHeader,
    })).toBe('WRITE_DB');
    expect(reconcileCell({
      header: 'Email', base: 'old', sheet: 'sheet', database: 'db', isProtected: isProtectedHeader,
    })).toBe('CONFLICT');
  });

  it('never imports a protected field changed in the sheet', () => {
    expect(reconcileCell({
      header: 'Student UUID', base: 'uuid', sheet: 'other', database: 'uuid',
      isProtected: isProtectedHeader,
    })).toBe('CONFLICT');
  });

  it('returns a row-level plan with conflicts separated', () => {
    const result = reconcileRow(
      { Email: 'old', 'Student UUID': 'uuid' },
      { Email: 'sheet', 'Student UUID': 'uuid' },
      { Email: 'old', 'Student UUID': 'uuid' },
      isProtectedHeader,
    );
    expect(result.imports).toEqual({ Email: 'sheet' });
    expect(result.conflicts).toEqual([]);
  });
});
