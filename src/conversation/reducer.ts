import type { Degree, Locale, VisaType } from '../domain/enums.js';
import { isActiveOwner } from '../domain/owners.js';
import type { ApplicationStatus } from '../domain/enums.js';

export interface AppSnapshot {
  readonly applicationId: string;
  readonly status: ApplicationStatus;
  readonly revision: number;
  readonly degree: Degree | null;
  readonly visaType: VisaType | null;
  readonly currentCountry: string | null;
  readonly confirmedNationality: string | null;
  readonly locale: Locale;
  readonly paused: boolean;
  readonly pausedReason: string | null;
  readonly remindersOptIn: boolean;
  readonly ownerId: string | null;
  readonly ownerApprovedAt: string | null;
  readonly openConfirmationId: string | null;
  readonly lastActivityAt: string;
}

export type AppEvent =
  | { readonly type: 'MESSAGE_RECEIVED'; readonly at: string; readonly contactId: string }
  | { readonly type: 'PRIVACY_ACK'; readonly at: string; readonly noticeVersion: string }
  | { readonly type: 'FILTERS_SET'; readonly at: string; readonly degree: Degree; readonly visaType: VisaType; readonly country: string }
  | { readonly type: 'DOCUMENT_RECEIVED'; readonly at: string; readonly documentId: string }
  | { readonly type: 'PASSPORT_CONFIRMED'; readonly at: string; readonly documentId: string; readonly nationality: string | null; readonly passportMasked: string }
  | { readonly type: 'ADMIN_APPROVAL'; readonly at: string; readonly ownerCode: string; readonly adminContactId: string }
  | { readonly type: 'PASSPORT_SYNCED'; readonly at: string }
  | { readonly type: 'DOCUMENT_CONFIRMED'; readonly at: string; readonly documentId: string }
  | { readonly type: 'PASSPORT_STAGING_EXPIRED'; readonly at: string }
  | { readonly type: 'STOP'; readonly at: string }
  | { readonly type: 'HELP'; readonly at: string }
  | { readonly type: 'STATUS'; readonly at: string }
  | { readonly type: 'PAUSE'; readonly at: string; readonly reason: string }
  | { readonly type: 'RESUME'; readonly at: string };

export type Effect =
  | { readonly kind: 'GENERATE_CHECKLIST' }
  | { readonly kind: 'STAGE_ONLY'; readonly documentId: string }
  | { readonly kind: 'CLOSE_CONFIRMATION' }
  | { readonly kind: 'CANCEL_STUDENT_OUTBOX' }
  | { readonly kind: 'CANCEL_REMINDERS' }
  | { readonly kind: 'CREATE_OWNER_REQUEST'; readonly passportMasked: string }
  | { readonly kind: 'ENQUEUE_ADMIN_OUTBOX'; readonly messageKind: string; readonly text: string }
  | { readonly kind: 'ENQUEUE_STUDENT_OUTBOX'; readonly messageKind: string; readonly text: string; readonly locale: Locale }
  | { readonly kind: 'SET_OWNER'; readonly ownerCode: string }
  | { readonly kind: 'ENQUEUE_JOB'; readonly jobKind: 'sync_passport' | 'sync_document' | 'extract'; readonly documentId?: string }
  | { readonly kind: 'ROUTE_TO_STAFF'; readonly reason: string };

export interface Reduced {
  readonly state: AppSnapshot;
  readonly effects: readonly Effect[];
}

function gated(state: AppSnapshot): boolean {
  return state.status === 'AWAITING_OWNER_APPROVAL'
    || state.status === 'PASSPORT_SYNCING'
    || state.status === 'PASSPORT_RECOVERY';
}

function advance(state: AppSnapshot, patch: Partial<AppSnapshot>, effects: readonly Effect[] = []): Reduced {
  return { state: { ...state, ...patch, revision: state.revision + 1 }, effects };
}

export function reduce(state: AppSnapshot, event: AppEvent): Reduced {
  if (state.paused && event.type !== 'RESUME' && event.type !== 'HELP') {
    return { state, effects: [] };
  }

  switch (event.type) {
    case 'MESSAGE_RECEIVED':
      return { state: { ...state, lastActivityAt: event.at }, effects: [] };

    case 'PRIVACY_ACK':
      if (state.status !== 'ONBOARDING') return { state, effects: [] };
      return advance(state, { status: 'AWAITING_PASSPORT' });

    case 'FILTERS_SET': {
      if (state.status !== 'ONBOARDING' && state.status !== 'AWAITING_PASSPORT') return { state, effects: [] };
      if (event.visaType === 'UNSPECIFIED') {
        return advance(state, { paused: true, pausedReason: 'UNSPECIFIED_VISA' }, [
          { kind: 'ROUTE_TO_STAFF', reason: 'UNSPECIFIED_VISA' },
        ]);
      }
      return advance(state, {
        degree: event.degree,
        visaType: event.visaType,
        currentCountry: event.country,
        status: 'AWAITING_PASSPORT',
      }, [{ kind: 'GENERATE_CHECKLIST' }]);
    }

    case 'DOCUMENT_RECEIVED':
      // Before passport confirmation (and while paused/gated) files are staged only.
      if (state.status !== 'COLLECTING') {
        return { state, effects: [{ kind: 'STAGE_ONLY', documentId: event.documentId }] };
      }
      return { state, effects: [{ kind: 'ENQUEUE_JOB', jobKind: 'extract', documentId: event.documentId }] };

    case 'PASSPORT_CONFIRMED': {
      if (state.status !== 'AWAITING_PASSPORT' && state.status !== 'PASSPORT_PENDING') return { state, effects: [] };
      if (event.nationality === null || event.nationality.trim() === '') {
        return advance(state, { status: 'PASSPORT_PENDING' }, [
          { kind: 'ROUTE_TO_STAFF', reason: 'NATIONALITY_UNRESOLVED' },
        ]);
      }
      const locale: Locale = event.nationality === 'BGD' ? 'bn' : 'en';
      return advance(state, {
        status: 'AWAITING_OWNER_APPROVAL',
        confirmedNationality: event.nationality,
        locale,
      }, [
        { kind: 'CLOSE_CONFIRMATION' },
        { kind: 'CANCEL_STUDENT_OUTBOX' },
        { kind: 'CREATE_OWNER_REQUEST', passportMasked: event.passportMasked },
        { kind: 'ENQUEUE_ADMIN_OUTBOX', messageKind: 'OWNER_ASSIGNMENT', text: `New case. Passport ${event.passportMasked}.` },
      ]);
    }

    case 'ADMIN_APPROVAL': {
      if (state.status !== 'AWAITING_OWNER_APPROVAL') return { state, effects: [] };
      if (!isActiveOwner(event.ownerCode)) {
        return { state, effects: [{ kind: 'ROUTE_TO_STAFF', reason: 'INVALID_OWNER' }] };
      }
      return advance(state, {
        status: 'PASSPORT_SYNCING',
        ownerId: event.ownerCode,
        ownerApprovedAt: event.at,
      }, [
        { kind: 'SET_OWNER', ownerCode: event.ownerCode },
        { kind: 'CANCEL_STUDENT_OUTBOX' },
        { kind: 'ENQUEUE_JOB', jobKind: 'sync_passport' },
      ]);
    }

    case 'PASSPORT_SYNCED':
      if (state.status !== 'PASSPORT_SYNCING') return { state, effects: [] };
      return advance(state, { status: 'COLLECTING' }, [{
        kind: 'ENQUEUE_STUDENT_OUTBOX',
        messageKind: 'CONTACT_QUESTION',
        text: state.locale === 'bn' ? 'দয়া করে মোবাইল নম্বর দিন।' : 'Please share your mobile number.',
        locale: state.locale,
      }]);

    case 'DOCUMENT_CONFIRMED':
      if (gated(state) || state.status !== 'COLLECTING') return { state, effects: [] };
      return { state, effects: [{ kind: 'ENQUEUE_JOB', jobKind: 'sync_document', documentId: event.documentId }] };

    case 'PASSPORT_STAGING_EXPIRED':
      if (state.status !== 'AWAITING_OWNER_APPROVAL') return { state, effects: [] };
      return advance(state, { status: 'PASSPORT_RECOVERY' }, [{ kind: 'CANCEL_STUDENT_OUTBOX' }]);

    case 'STOP':
      if (!state.remindersOptIn) return { state, effects: [] };
      return advance(state, { remindersOptIn: false }, [{ kind: 'CANCEL_REMINDERS' }]);

    case 'HELP':
    case 'STATUS':
      if (gated(state)) return { state, effects: [] };
      return { state, effects: [{
        kind: 'ENQUEUE_STUDENT_OUTBOX',
        messageKind: event.type,
        text: state.locale === 'bn' ? 'অনুগ্রহ করে STATUS লিখুন।' : 'Reply STATUS for your current list.',
        locale: state.locale,
      }] };

    case 'PAUSE':
      return advance(state, { paused: true, pausedReason: event.reason }, [{ kind: 'CANCEL_STUDENT_OUTBOX' }]);

    case 'RESUME':
      return advance(state, { paused: false, pausedReason: null });

    default:
      return { state, effects: [] };
  }
}
