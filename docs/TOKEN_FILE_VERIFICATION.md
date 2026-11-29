# Short-lived token-file verification — offline synthetic acceptance only

## Interface and scope

`src/adapters/verification-token.ts` provides `ShortLivedFileTokenProvider` implementing
`TokenProvider`. It accepts an absolute file path and an explicit epoch-millisecond
expiry. Token bytes are read privately from the file, never environment/argv/logs.
It does not parse or invent service-account JSON, refresh credentials, invoke gcloud,
contact metadata servers or make authentication network requests.

`src/runtime/verification.ts` exports `buildVerificationOcr(config, { fetchImpl? })`.
This is an explicit isolated verification factory, not a new production mode or a CLI
that automatically processes something. Calling the factory alone performs no network
or database operation and does not read the credential. A separately approved runner
must supply an isolated migrated PostgreSQL pool, existing authorized run UUID, reviewed
exact-scope conservative EUR quotes, and a real approved scanner. It must not use a pilot
pool or synthetic pricing/scanner fixtures for real processing.

Non-secret configuration shape (not an instruction to transmit):

```ts
const ocr = buildVerificationOcr({
  credential: {
    kind: 'short-lived-file',
    path: '/home/ubuntu/.config/paperoffice-verification/access-token.txt',
    expiresAt: conservativeActualExpiryEpochMs,
  },
  pool: isolatedVerificationPool,
  runId: alreadyProvisionedAuthorizationUuid,
  quotes: reviewedExactScopeEurQuotes,
  projectId: 'clever-rite-515818-b7',
  location: 'europe-west2',
  processorId: '6b43766029d02cb3',
  scanner: approvedScanner,
});
// No ocr.process call until all gates and separate activation approval pass.
```

An optional processorVersion is validated and included literally in the exact quoted
scope. The regional endpoint is derived only as `https://${location}-documentai.googleapis.com`;
no arbitrary base URL, credentials, query or injected resource path is accepted. The
owner-approved target is **europe-west2**, never `eu`. Existing production defaults and
service-account loader are intentionally unchanged. This factory returns no Drive,
Sheets, messaging or AI adapter. Vertex still needs its separately reviewed model,
region and bounded-price contract; do not infer those from OCR setup.

## File/expiry/security contract

Linux descriptor-relative `/proc/self/fd` traversal with `O_NOFOLLOW` rejects symlink
components. Ancestors must be root/current-user owned and not group/world writable,
except sticky temporary roots (needed for isolated test scratch). The immediate private
directory must be current-user-owned exactly 0700. File must be current-user-owned,
regular, exactly 0600, single-link and 1–8192 bytes. `O_NONBLOCK` avoids waiting on a FIFO.
Reads are bounded to 8193 bytes, use the same descriptor and reject changed size/mtime/
ctime. Token syntax allows opaque bearer characters and a single final LF, not embedded
whitespace, extra lines, JSON or empty data. Errors are fixed codes, not secret/path/body
content. Trusted same-UID/root administrators are outside this boundary.

Expiry must be finite, at most one hour ahead and more than 60 seconds away. File mtime
also must be less than one hour old (with the same 60-second safety margin); future mtime
beyond one-second filesystem clock rounding is rejected. Mtime is only a staleness bound,
**not proof of issuance or actual Google expiry**. Operator must supply a conservative
actual expiry measured from issuance. Tokens normally last approximately one hour.
No copied/touched token gains real lifetime. Missing/unsafe/stale/expired file denies
before transport. Each use reopens/revalidates; no disk token cache is retained.

OCR revalidates the same token again **after durable financial admission**, just before
transport, so file replacement/deletion or expiry while waiting on DB admission denies.
Any committed hold remains; no refund from local denial, 401, timeout or response loss.
401/403 fail closed, no refresh; factory disables **all automatic retries**, including
503/network errors. Redirects are disabled. Every actual attempt still uses the existing
monthly plus cumulative 100-cent run guard. No new authorization rows or quote defaults
are created. Manual later processing still consumes the same durable approval; do not
rotate UUIDs to replenish it. No paid authorization or Cloud identity is verified here.

## Verification evidence

RED logs outside repository under `/home/ubuntu/.hermes/cache/scratch/`:

- `po-token-red.log`: missing token provider module, expected new-feature failure.
- `po-token-factory-red.log`: missing isolated factory module.
- `po-token-revalidate-red.log`: missing `validateToken` method, one failed test.
- `po-token-post-admission-red.log`: intentionally removed revalidation hook; expected
  `VERIFICATION_TOKEN_UNAVAILABLE`, got `OCR_RESPONSE_MISSING_DOCUMENT` because transport
  was reached. Hook restored afterward.

Initial provider GREEN: `po-token-green.log` (190 unit tests). An intermediate combined
run caught submillisecond filesystem mtime rounding versus integer Date.now; the future
mtime bound now allows one second, without extending actual expiry. Final combined
verification: typecheck/lint/build passed; **208 unit, 138 integration, 2 e2e passed**,
including 19 token unit tests and 10 token integration tests. `git diff --check` passed,
and disposable harness container readback returned no remaining containers. Log:
`/home/ubuntu/.hermes/cache/scratch/po-token-verified.log`, exit 0. The existing passing
allowlist unit fixture still emits `TypeError: pool.query is not a function`; this is
not a warning-free output claim.

Reproduce from `/home/ubuntu/projects/PaperOffice`:

```sh
python3 deploy/native-scanner/verify-checks.py
# typecheck, lint, isolated build, full unit/integration/e2e
# sudo -n docker; disposable PostgreSQL 17; no external network;
# read-only source/toolchain; empty allowlisted synthetic env; resource limits;
# scratch-only writes; no real token/credentials/pilot mounts; automatic cleanup.
git diff --check
```

Tests use dummy bearer strings and injected transports only. They cover private token
reads, permissions, symlinks/ancestor symlinks/hardlinks, missing/nonregular/empty/oversize/
multiline/stale files, invalid expiry, re-read/removal/replacement, exact europe-west2 URL,
committed holds before transport, unknown/missing approval, 200/401/503/lost response,
no retry/refund and revalidation after admission. Ownership checks are implemented; tests
do not chown host files or claim adversarial same-UID/root isolation.

No real credential presence/content was inspected or consumed, no Google request/write,
paid call, live migration, restart, attachment enablement, key generation, commit or push.
The owner is still arranging credential transfer. Parent/operator handles any later
separately approved live auth check. Migration 0007/run approval remains not live-active.
