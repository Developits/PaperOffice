# Controlled OCR/AI live verification preflight — blocked

Later implementation supersedes old setup instructions below: `TOKEN_FILE_VERIFICATION.md`
adds an isolated short-lived token-file path (production SA startup unchanged). Owner target
is project `clever-rite-515818-b7`, processor `6b43766029d02cb3`, **europe-west2**, not `eu`.
See `SCOPED_CLOUD_NEXT_STEPS.md`; no further processor creation is instructed. Actual credential
transfer/auth verification, trusted pricing and live activation remain pending.

## Scope

User authorized at most **100 EUR cents total across OCR and AI for this session**, not per request. This supersedes the older pilot planning allowance for this test only. It does not approve subscriptions, quota increases, API activation, resource creation, shared/pilot migrations, student data processing, public intake or Workspace mutations. “Approved memory pending” is not migration approval; no global memory or policy was changed.

## Actual evidence (2026-11-27)

Executed from `/home/ubuntu/projects/PaperOffice`:

```sh
python3 scripts/controlled-live-preflight.py
```

Actual exit **2**, status `BLOCKED_NO_PAID_TRANSMISSION`. The script is offline and read-only; it cannot send provider requests or enable processing. `git diff --check` exited 0.

Privately inspected credential/configuration metadata only; no credential values were printed or copied. Existing Workspace authorized-user token has Workspace scopes but no Cloud platform/billing scope. Its OAuth client names project `clever-rite-515818-b7`; that is an identity hint, not verified project access, billing linkage or runtime permission. No gcloud or gws executable is installed. No standard ADC file or Google credential environment variable was found. Private pilot configuration has no Cloud identity path, project, OCR processor or Vertex model configured. No existing dedicated Cloud credential was found in inspected project/configuration locations. This is bounded discovery, not proof that no credential exists elsewhere.

Private pilot file readback confirms `LIVE_MESSAGING_ONLY=true`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, and a configured recipient allowlist. Recipient values were not printed; developer-only identity was not independently revalidated in this slice. Development `.env` remains mock. No running-container state or public endpoint was probed or changed.

**No paid OCR/AI transmission occurred.** There are therefore no provider request IDs, observed page counts or financial holds from this slice. This is not invoice evidence and not full-system acceptance. No Google API request (including OAuth refresh), Drive/Sheets mutation, API activation, billable resource creation, shared migration, service restart, installation, OpenCode, commit or push occurred. Existing dirty work was preserved.

## Concrete gates

1. Supply an existing restricted Cloud credential/config file through a secure local path or approved secret manager, never chat. Identify exact existing processor/version, region and stable model. Do not create missing resources implicitly.
2. Use read-only authenticated Cloud REST checks to verify project identity, linked enabled billing account/currency, existing API enablement, processors/models and runtime permissions. Workspace scopes cannot establish those facts. A missing-scope result would mean unverified access, not disabled billing.
3. Establish current authoritative, conservative **EUR whole-request** quotes for exact request URLs and bounded one-page synthetic input/output, with expiry and FX/tax/overhead evidence as applicable. No price or free-credit amount is invented here. An alert is not a cap; user-reported credit is not independently verified. Public price pages alone cannot establish this account's contract or a model not yet identified.
4. Before any paid transmission, create an isolated synthetic verification database and enforce a durable **100-cent cumulative session ceiling** across both adapters and every transport retry. Do not use the existing 500-cent monthly setting as session enforcement: reconciliation plus month rollover can replenish monthly capacity. Keep a durable session-level accounting limit independent of calendar periods and prove admission/replay/concurrency/retry/rollover denial first. The stricter guard is now implemented and synthetically verified (see `FINANCIAL_RUN_EVIDENCE.md`), but not active on any shared/pilot runtime: no live migration or authorization row was applied. Full-live wiring requires a pre-provisioned `PAID_RUN_AUTHORIZATION_ID`; changing month/quotes/monthly limit cannot replenish its immutable 100-cent ceiling.
5. Only after all gates pass, send the smallest synthetic one-page request through guarded adapters, with no real student input or Workspace writes. Record attempt UUIDs, provider IDs if returned, page/token bounds and held quotes. Retain uncertain charges; do not reconcile to zero from HTTP success/failure. Do not claim invoice proof or whole-pipeline success from an isolated call.

## Files in this slice

- New offline `scripts/controlled-live-preflight.py` and this report.
- Updated `TASKS.md` with the blocked stage and exact evidence.

The credential-discovery-only slice above did not rerun tests. The subsequent implementation
slice did: isolated typecheck/lint/build, 189 unit, 128 integration (including 8 cumulative-run
and 32 existing financial tests), and 2 e2e tests passed. See `FINANCIAL_RUN_EVIDENCE.md`.

## Subsequent owner-supplied Cloud evidence and next action

Owner confirmed project `clever-rite-515818-b7`; screenshot evidence shows Document AI,
Vertex AI, IAM and IAM Credentials APIs enabled, and
`paperoffice-runtime@clever-rite-515818-b7.iam.gserviceaccount.com` assigned
`roles/documentai.apiUser` plus `roles/aiplatform.user`. This supplied evidence does not
prove server authentication, billing currency/prices or processor/model availability.
No new Google API or paid request was made by this implementation. Server Cloud credentials
and exact processor/model remain missing. `SCOPED_CLOUD_NEXT_STEPS.md` contains owner-executed
Cloud Shell inspection/conditional OCR creation commands and the secure keyless recommendation.
Current runtime credential loader is private-key-only: external-account/impersonated ADC is
not silently supported. No long-lived key was generated, deployed, or requested in chat.
