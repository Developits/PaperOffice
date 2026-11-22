import type { RequirementStatus } from '../domain/enums.js';

export interface RequirementProgressRow {
  readonly category: string;
  readonly mandatory: boolean;
  readonly status: RequirementStatus;
}

export interface Progress {
  readonly mandatoryTotal: number;
  readonly mandatorySaved: number;
  readonly mandatoryExempt: number;
  readonly mandatoryMissing: number;
  readonly optionalTotal: number;
  readonly optionalSaved: number;
  readonly pending: number;
  readonly complete: boolean;
}

// EXEMPT never satisfies a mandatory category. Only SAVED counts as received,
// and only an active verified version may be in state SAVED.
export function buildProgress(rows: readonly RequirementProgressRow[], conflicts = 0): Progress {
  const mandatory = rows.filter((row) => row.mandatory);
  const optional = rows.filter((row) => !row.mandatory);
  const mandatorySaved = mandatory.filter((row) => row.status === 'SAVED').length;
  const pending = rows.filter((row) => row.status === 'PENDING').length;
  return {
    mandatoryTotal: mandatory.length,
    mandatorySaved,
    mandatoryExempt: mandatory.filter((row) => row.status === 'EXEMPT').length,
    mandatoryMissing: mandatory.filter((row) => row.status !== 'SAVED').length,
    optionalTotal: optional.length,
    optionalSaved: optional.filter((row) => row.status === 'SAVED').length,
    pending,
    complete: mandatory.length > 0 && mandatorySaved === mandatory.length && pending === 0 && conflicts === 0,
  };
}
