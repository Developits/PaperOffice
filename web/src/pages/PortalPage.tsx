import { useCallback, useEffect, useState } from 'react';
import { apiFetch, uploadFileStream, usePortalEvents } from '../api/client';
import { compressImageIfNeeded } from '../utils/imageCompress';

interface PortalSlot {
  category: string;
  label: string;
  mandatory: boolean;
  partCode: string;
  partLabel: string;
  status: 'MISSING' | 'SAVED' | 'EXEMPT';
  documentId?: string;
  version?: number;
  exceptionReason?: string;
  activeUpload?: { documentId: string; state: string; errorCode?: string };
}

interface PortalState {
  application: {
    id: string;
    status: string;
    locale: 'en' | 'bn';
    fullName: string;
    maskedPassport: string;
    degree: string | null;
    currentCountry: string | null;
    visaType: string | null;
    paused: boolean;
  };
  missingSlots: PortalSlot[];
  staffBlockedSlots: Array<{ category: string; label: string; mandatory: boolean; reason: string }>;
  uploadedSlots: PortalSlot[];
  counts: { mandatoryDone: number; mandatoryTotal: number; optionalDone: number; optionalTotal: number };
  finalReview: {
    confirmationId: string;
    code: string;
    fields: Array<{ key: string; value: string; editable: boolean }>;
    warnings: string[];
  } | null;
}

const STATE_LABELS: Record<string, { en: string; bn: string }> = {
  RECEIVED: { en: 'Queued', bn: 'অপেক্ষমাণ' },
  STAGED: { en: 'Scanned', bn: 'স্ক্যান সম্পন্ন' },
  EXTRACTING: { en: 'Reading with AI...', bn: 'তথ্য পড়া হচ্ছে...' },
  CONFIRMED: { en: 'Saving to Drive...', bn: 'ড্রাইভে সংরক্ষণ হচ্ছে...' },
  SYNCING: { en: 'Saving to Drive...', bn: 'ড্রাইভে সংরক্ষণ হচ্ছে...' },
  SAVED: { en: 'Saved', bn: 'সংরক্ষিত' },
  QUARANTINED: { en: 'File rejected — please re-upload', bn: 'ফাইল বাতিল — আবার আপলোড করুন' },
  STAFF_REVIEW: { en: 'Under staff review', bn: 'কর্মীদের পর্যালোচনায়' },
};

export function PortalPage({ token }: { token: string }) {
  const [state, setState] = useState<PortalState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'docs' | 'review'>(() =>
    window.location.hash === '#review' ? 'review' : 'docs',
  );
  const [progressBySlot, setProgressBySlot] = useState<Record<string, number>>({});
  const [slotErrors, setSlotErrors] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const data = await apiFetch<PortalState>(`/api/portal/${encodeURIComponent(token)}/state`);
      setState(data);
      setError(null);
      if (data.finalReview) {
        setEdits((prev) => {
          const next = { ...prev };
          for (const f of data.finalReview!.fields) {
            if (f.editable && next[f.key] === undefined) next[f.key] = f.value;
          }
          return next;
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'FAILED_TO_LOAD');
    }
  }, [token]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  usePortalEvents(token, loadState);

  const handleUpload = async (slot: PortalSlot, rawFile: File, replacesDocumentId?: string) => {
    const slotKey = `${slot.category}:${slot.partCode}`;
    setSlotErrors((prev) => {
      const copy = { ...prev };
      delete copy[slotKey];
      return copy;
    });
    setProgressBySlot((prev) => ({ ...prev, [slotKey]: 1 }));
    try {
      const file = await compressImageIfNeeded(rawFile);
      await uploadFileStream(token, {
        category: slot.category,
        partCode: slot.partCode,
        file,
        ...(replacesDocumentId ? { replacesDocumentId } : {}),
        onProgress: (pct) => setProgressBySlot((prev) => ({ ...prev, [slotKey]: pct })),
      });
      await loadState();
    } catch (e) {
      setSlotErrors((prev) => ({
        ...prev,
        [slotKey]: e instanceof Error ? e.message : 'UPLOAD_FAILED',
      }));
    } finally {
      setProgressBySlot((prev) => {
        const copy = { ...prev };
        delete copy[slotKey];
        return copy;
      });
    }
  };

  const handleConfirmAll = async () => {
    if (!state?.finalReview) return;
    setConfirming(true);
    try {
      await apiFetch(`/api/portal/${encodeURIComponent(token)}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: state.finalReview.code, edits }),
      });
      setTab('docs');
      await loadState();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'CONFIRM_FAILED');
    } finally {
      setConfirming(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-sm border border-slate-200 p-6 text-center">
          <h1 className="text-lg font-semibold text-slate-900">Link Unavailable</h1>
          <p className="mt-2 text-sm text-slate-600">
            This upload link is invalid or expired ({error}). Reply <strong>LINK</strong> on WhatsApp to get a fresh link.
          </p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 text-sm text-slate-500">
        Loading your document checklist...
      </div>
    );
  }

  const bn = state.application.locale === 'bn';
  const pct = state.counts.mandatoryTotal > 0
    ? Math.round((state.counts.mandatoryDone / state.counts.mandatoryTotal) * 100)
    : 0;

  const missingMandatory = state.missingSlots.filter((s) => s.mandatory);
  const missingOptional = state.missingSlots.filter((s) => !s.mandatory);

  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between">
          <div>
            <h1 className="text-base font-bold text-slate-900">PaperOffice</h1>
            <p className="text-xs text-slate-500">
              {state.application.fullName || 'Student'} • {state.application.maskedPassport}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            {bn ? 'লাইভ' : 'Live'}
          </span>
        </div>
        <div className="max-w-2xl mx-auto px-4 pb-3">
          <div className="flex justify-between text-xs text-slate-600 mb-1">
            <span>
              {bn
                ? `বাধ্যতামূলক নথি: ${state.counts.mandatoryDone}/${state.counts.mandatoryTotal}`
                : `Mandatory: ${state.counts.mandatoryDone}/${state.counts.mandatoryTotal} uploaded`}
            </span>
            <span>{pct}%</span>
          </div>
          <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
            <div className="h-full bg-emerald-600 transition-all duration-300" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-5 space-y-5">
        {state.application.paused && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">
            {bn
              ? 'আপনার আবেদনটি বর্তমানে কর্মীদের পর্যালোচনায় সাময়িকভাবে বিরতিতে আছে।'
              : 'Your application is currently paused for staff review.'}
          </div>
        )}

        {state.application.status === 'COMPLETE' && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-sm text-emerald-900">
            {bn
              ? 'আপনার আবেদন সম্পূর্ণ হয়েছে! প্রয়োজন হলে নিচ থেকে যেকোনো ঐচ্ছিক বা আপডেটেড নথি পাঠাতে পারেন।'
              : 'Your application is complete! You can still upload optional documents or replace any file below.'}
          </div>
        )}

        {state.finalReview && (
          <div className="flex gap-2 bg-white p-1 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => setTab('docs')}
              className={`flex-1 py-2 text-sm font-medium rounded-lg ${tab === 'docs' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
            >
              {bn ? 'নথিপত্র' : 'Documents'}
            </button>
            <button
              type="button"
              onClick={() => setTab('review')}
              className={`flex-1 py-2 text-sm font-medium rounded-lg ${tab === 'review' ? 'bg-emerald-600 text-white' : 'text-emerald-700 bg-emerald-50'}`}
            >
              {bn ? 'তথ্য যাচাই ও নিশ্চিত করুন' : 'Review & Confirm'}
            </button>
          </div>
        )}

        {tab === 'review' && state.finalReview ? (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              {bn ? 'আপনার তথ্য যাচাই ও সংশোধন করুন' : 'Review & Edit Your Details'}
            </h2>
            <div className="space-y-3">
              {state.finalReview.fields.map((f) => (
                <div key={f.key}>
                  <label className="block text-xs font-medium text-slate-500 uppercase mb-1">
                    {f.key.replaceAll('_', ' ')}
                  </label>
                  <input
                    type="text"
                    disabled={!f.editable}
                    value={f.editable ? (edits[f.key] ?? f.value) : f.value}
                    onChange={(e) => setEdits((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                  />
                </div>
              ))}
            </div>
            <button
              type="button"
              disabled={confirming}
              onClick={() => void handleConfirmAll()}
              className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm disabled:opacity-50"
            >
              {confirming
                ? (bn ? 'সংরক্ষণ হচ্ছে...' : 'Saving...')
                : (bn ? 'সব তথ্য নিশ্চিত করুন' : 'Confirm & Save All Details')}
            </button>
          </section>
        ) : (
          <>
            {missingMandatory.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {bn ? 'বাকি বাধ্যতামূলক নথি' : 'Missing Mandatory Documents'}
                </h2>
                {missingMandatory.map((slot) => (
                  <SlotCard
                    key={`${slot.category}:${slot.partCode}`}
                    slot={slot}
                    bn={bn}
                    progress={progressBySlot[`${slot.category}:${slot.partCode}`]}
                    error={slotErrors[`${slot.category}:${slot.partCode}`]}
                    onFile={(file) => void handleUpload(slot, file)}
                  />
                ))}
              </section>
            )}

            {state.staffBlockedSlots.length > 0 && (
              <section className="space-y-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-700">
                  {bn ? 'কর্মীদের পর্যালোচনা প্রয়োজন' : 'Awaiting Staff Definition'}
                </h2>
                {state.staffBlockedSlots.map((b) => (
                  <div key={b.category} className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-sm">
                    <div className="font-medium text-amber-900">{b.label}</div>
                    <div className="text-xs text-amber-700 mt-0.5">{b.reason}</div>
                  </div>
                ))}
              </section>
            )}

            {missingOptional.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {bn ? 'ঐচ্ছিক নথি (বাকি)' : 'Optional Documents'}
                </h2>
                {missingOptional.map((slot) => (
                  <SlotCard
                    key={`${slot.category}:${slot.partCode}`}
                    slot={slot}
                    bn={bn}
                    progress={progressBySlot[`${slot.category}:${slot.partCode}`]}
                    error={slotErrors[`${slot.category}:${slot.partCode}`]}
                    onFile={(file) => void handleUpload(slot, file)}
                  />
                ))}
              </section>
            )}

            {state.uploadedSlots.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {bn ? 'আপলোড সম্পন্ন' : 'Uploaded & Waived'}
                </h2>
                {state.uploadedSlots.map((slot) => (
                  <div
                    key={`${slot.category}:${slot.partCode}`}
                    className="bg-white rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-sm font-medium text-slate-900">
                        {slot.label} {slot.partLabel ? `— ${slot.partLabel}` : ''}
                      </div>
                      <div className="text-xs text-emerald-700 mt-0.5">
                        {slot.status === 'EXEMPT'
                          ? (bn ? `মওকুফ (${slot.exceptionReason ?? 'Staff'})` : `Waived (${slot.exceptionReason ?? 'Staff'})`)
                          : (bn ? `সংরক্ষিত ✓ (v${slot.version ?? 1})` : `Saved ✓ (v${slot.version ?? 1})`)}
                      </div>
                    </div>
                    {slot.status === 'SAVED' && (
                      <label className="shrink-0 cursor-pointer px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50">
                        {bn ? 'পরিবর্তন' : 'Replace'}
                        <input
                          type="file"
                          accept="application/pdf,image/jpeg,image/png"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUpload(slot, f, slot.documentId);
                            e.currentTarget.value = '';
                          }}
                        />
                      </label>
                    )}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function SlotCard({
  slot,
  bn,
  progress,
  error,
  onFile,
}: {
  slot: PortalSlot;
  bn: boolean;
  progress?: number;
  error?: string;
  onFile: (file: File) => void;
}) {
  const active = slot.activeUpload;
  const statusInfo = active ? STATE_LABELS[active.state] : undefined;

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">
            {slot.label} {slot.partLabel ? `— ${slot.partLabel}` : ''}
          </div>
          {statusInfo && (
            <div className={`text-xs mt-0.5 ${active?.state === 'QUARANTINED' ? 'text-rose-600 font-medium' : 'text-sky-700'}`}>
              {bn ? statusInfo.bn : statusInfo.en}
              {active?.errorCode ? ` (${active.errorCode})` : ''}
            </div>
          )}
          {error && <div className="text-xs text-rose-600 mt-0.5">{error}</div>}
        </div>
        <label className="shrink-0 cursor-pointer px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium">
          {bn ? 'আপলোড' : 'Upload'}
          <input
            type="file"
            accept="application/pdf,image/jpeg,image/png"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
              e.currentTarget.value = '';
            }}
          />
        </label>
      </div>
      {progress !== undefined && (
        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
          <div className="h-full bg-sky-600 transition-all" style={{ width: `${progress}%` }} />
        </div>
      )}
    </div>
  );
}
