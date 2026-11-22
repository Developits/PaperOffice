import { describe, expect, it } from 'vitest';
import { parseAdminCommand } from '../../src/conversation/admin.js';

describe('administrator command parser', () => {
  it('accepts only case-bound approvals with an active owner code', () => {
    expect(parseAdminCommand('APPROVE req-1 token123 Mukter')).toEqual({
      kind: 'APPROVE', caseId: 'req-1', token: 'token123', ownerCode: 'Mukter',
    });
    expect(parseAdminCommand('APPROVE req-1 token123 Own')?.ownerCode).toBe('Own');
  });

  it('rejects unknown owners, extra arguments and unrelated commands', () => {
    expect(parseAdminCommand('APPROVE req-1 token123 Other')).toBeNull();
    expect(parseAdminCommand('APPROVE req-1 token123 Mukter extra')).toBeNull();
    expect(parseAdminCommand('STATUS')).toBeNull();
    expect(parseAdminCommand('')).toBeNull();
  });
});
