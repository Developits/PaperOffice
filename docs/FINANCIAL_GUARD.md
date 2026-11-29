# Durable paid OCR/AI authorization guard

## Scope and non-guarantees

The guard is an **application authorization ceiling of 500 integer EUR cents per UTC month**, not a Google billing cap or a promise that an invoice will be at most €5. It only controls requests made through this application's guarded Document AI and Vertex REST adapters, sharing this PostgreSQL ledger. Other applications, Cloud projects, identities, users, API consumers, Workspace/messaging charges, infrastructure, taxes, currency changes and provider billing variance are not controlled. Google billing currency, credits, free allowances and final charges are **not automatically known**. No live Google billing, prices, credentials or acceptance were verified here.

Empty pricing configuration denies paid requests. Do not substitute public USD list prices, presumed credits, model-reported usage or guessed FX for a reliable conservative EUR upper bound. If such a bound cannot be established, leave OCR/AI disabled. Fixtures under `tests/helpers/financial.ts` are **invented synthetic test amounts, never Google prices**.

## Paid-path inventory and wiring

- `src/adapters/document-ai-rest.ts`: the only Document AI `:process` HTTP path. It requires the financial guard, enforces input bytes and repeats the configured native/isolated scanner preflight before paying. Production wiring uses the same `MAX_PAGES` for scanner and authorization. A scanner failure/quarantine denies the request; no page count is trusted from a filename or provider response after payment.
- `src/adapters/vertex-ai-rest.ts`: the only Vertex `:generateContent` HTTP path. It checks the complete serialized JSON request, not just truncated OCR text; sends explicit `maxOutputTokens`, `candidateCount: 1`, and `thinkingBudget: 0`. A model that cannot support the configured bounded generation contract must not receive a trusted quote.
- `src/jobs/extract.ts`: existing `classifyDocument` is deterministic/local, not a separate paid classifier. It calls the guarded OCR adapter before classification and the guarded extraction adapter afterward. Re-extraction/job replay uses new independently charged reservations; no assumed provider idempotency.
- `src/adapters/http.ts`: authorization runs **inside each transport retry iteration, outside the retry catch**, immediately before `fetch`. Thus HTTP 429/5xx, network errors, timeouts and lost responses need another reservation before another transmission. Redirects are disabled for both paid adapters so fetch cannot silently issue an extra paid request. Guard/DB denials are not converted into retryable network failures.
- `src/runtime/providers.ts`, `src/worker.ts`, `src/scheduler.ts`: production adapters receive the existing pool-backed guard. Absent guard is denied even with an injected transport. There is no URL-based test exception or live financial bypass flag. Mock providers remain local and unchanged. Messaging-only startup returns disabled OCR/AI before pricing parsing or Google credential loading; it requires no pricing or Google credentials.

Consent, owner-approval, pilot-recipient, sensitive-media and messaging gates remain upstream and unchanged. Financial authorization is additional permission, never a replacement. Already-transmitted requests cannot be recalled by STOP, pause or freeze.

## Cumulative controlled-verification authorization (implemented, not deployed)

Migration `0007_financial_runs.sql` adds `financial_runs` and an attributed reservation `run_id`.
Each explicitly provisioned authorization UUID has an immutable **100-cent total** ceiling,
independent of calendar months. No environment setting can raise it. Full-live production
provider construction requires `PAID_RUN_AUTHORIZATION_ID`; empty fails closed, malformed IDs
fail configuration validation and unknown IDs cannot reserve. There is deliberately no
controlled-mode flag which can silently select monthly-only operation. Mock and messaging-only
providers return before this requirement. Legacy monthly-only repository/guard callers remain
available for the existing synthetic tests, but are not selected by full-live runtime wiring.

Admission holds the existing singleton lock and updates run spent+held and monthly spent+held
in the same short transaction. A monthly denial rolls back the run update. Every actual OCR/AI
HTTP attempt and retry uses the same configured run ID; restart or quote/monthly configuration
changes cannot replenish it. Existing unresolved-old-month denial remains. Reconciliation
replaces the run hold with the full actual cost exactly once. Proven no-charge evidence can
release a hold; confirmed spending remains cumulative across rollover. Underquoted actual debt
is recorded without clipping (and may exceed 100), freezes authorization globally and is never
misrepresented as satisfying the admission invariant.

Provision **one row for the single approved session**, only after separate database/migration
approval, against the intended isolated verification database. Reuse its UUID across all workers,
retries and restarts; never mint a new row to regain this session's allowance. An operator with
SQL privileges is trusted, as in the monthly ledger; this does not defend against ledger deletion
or a privileged operator fabricating a second approval. Runtime does not create approvals.
Example template, **not executed on shared/pilot data**:

```sql
INSERT INTO financial_runs(id, authorization_evidence)
VALUES ('APPROVED_SESSION_UUID', 'OPAQUE_OWNER_APPROVAL_REFERENCE')
ON CONFLICT (id) DO NOTHING;
SELECT id, limit_cents, authorization_evidence, spent_cents, held_cents
FROM financial_runs WHERE id = 'APPROVED_SESSION_UUID';
```

The evidence and ceiling must match on readback before selecting that ID in configuration.
Financial rows remain independent of document retention. No live migration, approval row,
Cloud identity, price attestation or paid transmission was activated by these code changes.
See `FINANCIAL_RUN_EVIDENCE.md` for isolated synthetic results.

## Configuration contract

- `PAID_MONTHLY_EUR_CENTS=500`: integer, may be reduced to 0, cannot exceed 500. Existing successfully established period ceilings cannot be raised by another worker's configuration. Use consistent settings across workers.
- `PAID_TRUSTED_QUOTES_JSON=[]`: operator-supplied array. Empty is safe/default-deny. Invalid structure fails closed in the full live runtime. Messaging-only and mock runtime do not parse it.
- `VERTEX_MAX_OUTPUT_TOKENS=0`: default prevents paid extraction; choose an explicitly approved positive bound only after pricing/model review.
- `MONTHLY_BUDGET`: legacy unused planning configuration; **not** financial authorization.

Each quote must contain all fields defined by `PaidQuote` in `src/security/financial-guard.ts`:

| Field | Required evidence/meaning |
| --- | --- |
| `scope` | Exact request URL, including project, region, processor/version or model and operation. No wildcard or fallback. Pin/review provider versions. |
| `currency` | Exactly `EUR`; missing/other currency is rejected. |
| `upperBoundCents` | Positive integer, at most 500, **whole-request worst-case charge**, not an average or price per token/page. Round conservatively upward externally. |
| `evidence` | Opaque reviewed pricing/FX/contract evidence reference; no secrets, documents or personal data. |
| `validUntil` | UTC ISO timestamp; checked again with the DB clock after waiting on the admission lock. |
| `maxRequestBytes` | Complete serialized request byte ceiling (up to 32 MiB). Include base64 expansion, prompts and response schema. |
| `maxPages` | Positive ceiling, at most 15. OCR reserves for configured maximum pages, not optimistic actual pages. |
| `maxInputTokens` | Positive conservative input-token ceiling. For Vertex, serialized UTF-8 request bytes must not exceed it. |
| `maxOutputTokens` | Positive output bound covering all potentially billed generation under this exact model/configuration. |
| `utf8BytesBoundInputTokens` | Must be `true`: operator has established that complete serialized UTF-8 bytes conservatively bound input tokens for this pinned request/model contract, including provider-side schema handling. **The app does not prove this tokenizer claim.** If not defensible, no quote may be configured. For OCR no token calculation is used. |
| `includesAllBillableUsage` | Must be `true`: reviewed bound covers all billable features/usage for the exact request, including any hidden/reasoning/overhead charges; do not configure if unknown. |

No usable live quote example is supplied because no trusted prices or final billing currency are established. Boolean attestations are operator trust inputs, not proof of provider billing. Quotes are snapshotted with reservations so later configuration changes do not erase the authorization evidence.

## Durability, concurrency and ambiguity

Migration `0006_financial_guard.sql` adds three independent financial tables and a UTC month function. All workers serialize short reservation/reconciliation transactions on the singleton control row; spent-plus-held admission is an atomic PostgreSQL update. No DB transaction remains open across a provider request. The hard ceiling is enforced in configuration, repository validation and SQL constraints on period/reservation amounts.

One generated UUID identifies one attempted transmission. Its durable row is committed before transport. Reusing a reservation UUID never authorizes another send; a duplicate reservation is rejected. A lost reservation-commit response causes no send; if the commit actually succeeded its hold remains. Crashing after reservation but before send also leaves a hold, because the app cannot safely infer that nothing was charged after a crash. Job retry/new process obtains a new reservation rather than replaying a previous authorization. This is application reservation idempotency, not a claim of provider exactly-once delivery.

A period is determined once from PostgreSQL `clock_timestamp()` in UTC during admission, independent of session timezone; it remains attached to the reservation. This is the application's authorization month, not necessarily the provider invoice's billing period. Any unresolved reservation in another month blocks new authorization, so rollover cannot discard an ambiguous liability. No timer, job lease expiry, age, STOP/pause, extraction failure, staging deletion or retention sweep releases financial holds.

Every response remains held until evidence-based reconciliation: success, missing/malformed response, 400/401/403, 429, 5xx, timeouts and lost responses are not proof of final EUR cost or no charge. Observed OCR page count or Vertex token usage exceeding the approved bounds also freezes subsequent authorization without releasing the unknown charge; the control row retains a freeze reason. This intentionally sacrifices availability for financial safety. Existing job attempt exhaustion/operational recovery still applies to financially denied work; replenishing/reconciling money does not falsely mark the document processed or automatically requeue DEAD work.

## Operator reconciliation and recovery

Use only approved SSH/operator access with the intended database explicitly supplied in the environment. This CLI does not load `.env`, call Google, fetch billing, enable APIs or change provider billing. It is not exposed as an HTTP endpoint.

```sh
node_modules/.bin/tsx scripts/financial-reconcile.ts \
  --reservation UUID \
  --confirmed-eur-cents INTEGER \
  --evidence OPAQUE_CONFIRMED_COST_EVIDENCE_REF
```

- Supply a confirmed **final** conservative EUR-cent amount attributed to that exact reservation. Zero is permitted **only when the evidence proves no charge**; HTTP status, absence of a local receipt, elapsed time or missing billing export row does not prove it.
- If provider evidence cannot attribute final EUR cost to an attempt, retain its full hold. Scope/time alone need not provide sufficient billing attribution. There is no automatic billing reconciliation or usage-to-price inference.
- Repeating exactly the same reconciliation is idempotent; different cost/evidence after finalization is rejected. The CLI reads the exact row back before reporting verification.
- Confirmed cost replaces the hold in its original period. If actual cost exceeds its reservation, record the **entire actual cost**, including debt; set the global freeze in the same transaction. Future calls are denied even in later months, while outstanding calls may still finish. Overspend is not clipped to 500 or hidden.
- There is deliberately **no automatic unfreeze command**. After underquotation, stop paid work, reconcile all outstanding attempts, resolve debt, obtain a new reliable pricing bound and separately approve a reviewed operational recovery. Do not flip the control row just to resume work.
- Retain financial rows and opaque evidence independently of sensitive original/OCR retention; approve a financial evidence retention period separately. Do not delete ledger rows to regain budget. Back up/restore this ledger together with workflow state; a restore losing reservations can invalidate the ceiling and requires outbound freeze and external reconciliation before resuming.

Read-only investigation (authorized DB access only): inspect `financial_reservations` where `actual_cents IS NULL`, the stored quote snapshot/evidence, period totals and `financial_control.frozen`. Do not put document bodies or credentials in evidence references. The runtime DB/SSH administrator is trusted; this is not protection against a malicious privileged operator rewriting accounting.

## Verification and release gates

See `FINANCIAL_GUARD_EVIDENCE.md` for actual isolated synthetic commands/results. No live call, API enablement, billing/Google write, service restart, attachment activation or timer activation is authorized by this implementation.

Before paid activation: review exact processor/model, billed currency/credits without assumptions, reliable conservative EUR whole-request quotes and expiry, page/token contracts, permissions, debt/old holds, backup continuity, scanner operation and all existing consent/owner/pilot gates. Broad multi-project or other-user Cloud spend needs independent provider-side controls and monitoring; this application cannot enforce it. Keep messaging-only/intake-disabled operation unchanged until separately approved.
