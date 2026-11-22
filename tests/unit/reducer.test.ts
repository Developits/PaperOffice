import { describe, expect, it } from 'vitest';
import { reduce, type AppSnapshot, type AppEvent } from '../../src/conversation/reducer.js';
import { buildProgress } from '../../src/conversation/progress.js';

function state(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    applicationId: 'app-1',
    status: 'ONBOARDING',
    revision: 0,
    degree: null,
    visaType: null,
    currentCountry: null,
    confirmedNationality: null,
    locale: 'en',
    paused: false,
    pausedReason: null,
    remindersOptIn: true,
    ownerId: null,
    ownerApprovedAt: null,
    openConfirmationId: null,
    lastActivityAt: '2026-11-18T00:00:00.000Z',
    ...overrides,
  };
}

const filters: AppEvent = {
  type: 'FILTERS_SET', at: '2026-11-18T00:00:00.000Z',
  degree: 'MASTER', visaType: 'ITALY_FAMILY', country: 'ITA',
};

function confirmPassport(nationality: string | null): AppEvent {
  return {
    type: 'PASSPORT_CONFIRMED', at: '2026-11-18T00:01:00.000Z',
    documentId: 'doc-passport', nationality, passportMasked: '••••4567',
  };
}

describe('deterministic conversation reducer', () => {
  it('stays English through onboarding and switches only on confirmed BGD nationality', () => {
    const onboarded = reduce(state(), filters);
    expect(onboarded.state.locale).toBe('en');
    expect(onboarded.state.status).toBe('AWAITING_PASSPORT');

    const bangladeshi = reduce(onboarded.state, confirmPassport('BGD'));
    expect(bangladeshi.state.locale).toBe('bn');
    const other = reduce(onboarded.state, confirmPassport('ITA'));
    expect(other.state.locale).toBe('en');
    const unknown = reduce(onboarded.state, confirmPassport(null));
    expect(unknown.state.locale).toBe('en');
    expect(unknown.state.status).toBe('PASSPORT_PENDING');
    expect(unknown.effects.some((e) => e.kind === 'ROUTE_TO_STAFF')).toBe(true);
  });

  it('stages a file received before passport without any permanent effect', () => {
    const result = reduce(state({ status: 'AWAITING_PASSPORT' }), {
      type: 'DOCUMENT_RECEIVED', at: '2026-11-18T00:00:10.000Z', documentId: 'doc-hsc',
    });
    expect(result.effects).toEqual([{ kind: 'STAGE_ONLY', documentId: 'doc-hsc' }]);
    expect(result.effects.some((e) => e.kind === 'ENQUEUE_JOB')).toBe(false);
  });

  it('opens the gate atomically with zero student outbound and no sync job', () => {
    const result = reduce(state({ status: 'AWAITING_PASSPORT' }), confirmPassport('BGD'));
    expect(result.state.status).toBe('AWAITING_OWNER_APPROVAL');
    expect(result.effects.some((e) => e.kind === 'CREATE_OWNER_REQUEST')).toBe(true);
    expect(result.effects.some((e) => e.kind === 'CANCEL_STUDENT_OUTBOX')).toBe(true);
    expect(result.effects.some((e) => e.kind === 'ENQUEUE_ADMIN_OUTBOX')).toBe(true);
    expect(result.effects.some((e) => e.kind === 'ENQUEUE_STUDENT_OUTBOX')).toBe(false);
    expect(result.effects.some((e) => e.kind === 'ENQUEUE_JOB')).toBe(false);

    for (const event of [
      { type: 'STATUS' as const, at: '2026-11-18T00:02:00.000Z' },
      { type: 'HELP' as const, at: '2026-11-18T00:03:00.000Z' },
    ]) {
      const reply = reduce(result.state, event);
      expect(reply.effects.some((e) => e.kind === 'ENQUEUE_STUDENT_OUTBOX')).toBe(false);
    }
  });

  it('accepts only one authorized owner decision and remains silent until sync', () => {
    const gated = reduce(state({ status: 'AWAITING_PASSPORT' }), confirmPassport('ITA')).state;
    const approved = reduce(gated, {
      type: 'ADMIN_APPROVAL', at: '2026-11-18T00:05:00.000Z',
      ownerCode: 'Mukter', adminContactId: 'admin-1',
    });
    expect(approved.state.status).toBe('PASSPORT_SYNCING');
    expect(approved.state.ownerId).toBe('Mukter');
    expect(approved.effects.some((e) => e.kind === 'ENQUEUE_JOB' && e.jobKind === 'sync_passport')).toBe(true);
    expect(approved.effects.some((e) => e.kind === 'ENQUEUE_STUDENT_OUTBOX')).toBe(false);

    const duplicate = reduce(approved.state, {
      type: 'ADMIN_APPROVAL', at: '2026-11-18T00:06:00.000Z',
      ownerCode: 'Own', adminContactId: 'admin-1',
    });
    expect(duplicate.effects).toEqual([]);
    expect(duplicate.state.ownerId).toBe('Mukter');

    const invalid = reduce(gated, {
      type: 'ADMIN_APPROVAL', at: '2026-11-18T00:05:00.000Z',
      ownerCode: 'Other', adminContactId: 'admin-1',
    });
    expect(invalid.state.status).toBe('AWAITING_OWNER_APPROVAL');
  });

  it('releases student messages only after passport sync, in the selected locale', () => {
    const synced = reduce(state({ status: 'PASSPORT_SYNCING', locale: 'bn' }), {
      type: 'PASSPORT_SYNCED', at: '2026-11-18T00:10:00.000Z',
    });
    expect(synced.state.status).toBe('COLLECTING');
    const message = synced.effects.find((e) => e.kind === 'ENQUEUE_STUDENT_OUTBOX');
    expect(message).toBeDefined();
    if (message?.kind === 'ENQUEUE_STUDENT_OUTBOX') expect(message.locale).toBe('bn');
  });

  it('honours STOP and never exposes raw identifiers through effects', () => {
    const stopped = reduce(state({ remindersOptIn: true }), {
      type: 'STOP', at: '2026-11-18T00:02:00.000Z',
    });
    expect(stopped.state.remindersOptIn).toBe(false);
    expect(stopped.effects).toEqual([{ kind: 'CANCEL_REMINDERS' }]);

    const result = reduce(state({ status: 'AWAITING_PASSPORT' }), confirmPassport('BGD'));
    expect(JSON.stringify(result)).not.toContain('A0000001');
    expect(JSON.stringify(result.effects)).toContain('••••4567');
  });

  it('does not count EXEMPT as received in progress', () => {
    const progress = buildProgress([
      { category: 'PASSPORT', mandatory: true, status: 'SAVED' },
      { category: 'CV', mandatory: true, status: 'EXEMPT' },
      { category: 'HSC_CERT', mandatory: true, status: 'MISSING' },
      { category: 'MOI', mandatory: false, status: 'SAVED' },
    ]);
    expect(progress).toEqual({
      mandatoryTotal: 3,
      mandatorySaved: 1,
      mandatoryExempt: 1,
      mandatoryMissing: 2,
      optionalTotal: 1,
      optionalSaved: 1,
      pending: 0,
      complete: false,
    });
  });
});
