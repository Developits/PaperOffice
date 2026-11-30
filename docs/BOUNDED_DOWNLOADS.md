# Step one: bounded binary download admission

## Implemented scope

Continues `WORKER_NATIVE_INTAKE.md`; supersedes only its unbounded-download limitation. **Not the whole staging/image-safety stage and not an attachment rollout.**

- `requestBytesWithMeta` consumes `ReadableStream` chunks, checks a numeric Content-Length before the first read, and enforces a running count before retaining each chunk. It cancels rejected/error/redirect response bodies. The returned Buffer is assembled only after the stream fits the ceiling. Accepted files still occupy bounded memory and are scanned/encrypted through existing contracts; this is not streaming encryption or zero-copy ingestion.
- One absolute deadline covers fetch, redirect chain, body and retry waits (30 seconds by default). Native fetch TimeoutError terminates this download call without restarting its timeout; durable job retry remains the existing recovery policy.
- `stageMedia` supplies configured `MAX_FILE_BYTES` through the optional `MediaProvider.download` limits to Meta, retired transport and legacy OpenWA session-api binary adapters. Standalone calls default to 15 MiB. Oversized transport results become QUARANTINED/OVERSIZE without scanner or storage calls; timeouts remain retryable and create no objects.
- Redirects remain allowlisted and limited to three; bodies are cancelled between hops. Reject URL credentials, non-HTTP protocols, HTTPS downgrade and authenticated cross-origin redirects (including port changes). Legacy OpenWA refuses redirects entirely to protect its API key/session route. This intentionally fails closed if a provider starts requiring cross-origin authenticated redirects; separately verify the provider contract before relaxing this.
- **Current OpenWA v5 Easy API media remains disabled.** No synthetic base64 response contract was added or live gateway attachment acceptance claimed. A future base64 path needs encoded-envelope and decoded-byte ceilings before decoding; the current binary path does not decode base64. Gzip HTTP decompression is counted after fetch decoding and tested with real HTTP.

## Test-first evidence

Working tree: `/home/ubuntu/projects/PaperOffice`; pre-existing dirty changes preserved, no commit/push.

1. Initial `python3 deploy/native-scanner/verify-checks.py` RED: header regression resolved 9 bytes with an 8-byte ceiling instead of rejecting. Then the isolated targeted test passed after the counting reader implementation.
2. Targeted RED: stalled custom stream timed out at test deadline; added shared abort deadline. Targeted adapter RED: Meta/retired transport/legacy OpenWA each accepted nine bytes despite caller ceiling eight; limits wiring made these GREEN. Authenticated redirect RED: downgrade/URL credentials/cross-origin all resolved; restrictions made these GREEN.
3. Actual old-image worker RED, command below: header fixture sent **1048581 bytes** before rejection, failing `reject header before fixture sends body` (expected zero). Cleanup/pilot invariants still verified in scratch RED JSON.
4. First rebuilt actual-worker run exposed native fetch timeout retrying (three GETs while harness expected two); not treated as acceptance. Added unit RED observing four fetch attempts rather than one for TimeoutError, then fixed native timeout classification/no restart and the shared total deadline.
5. Final rebuilt worker GREEN: four download cases passed. Final combined source checks passed: typecheck/lint/build, **24 unit files / 183 tests**, **23 integration files / 78 tests**, **1 e2e file / 2 tests**. The unrelated existing retired transport fixture still emits `TypeError: pool.query is not a function`; assertions pass, stderr is not pristine. `git diff --check` passed.

Targeted RED/GREEN used a read-only selected-source Docker sandbox, `node:26.13.1-bookworm-slim`, `--network none`, UID/GID 1000, dropped capabilities/no-new-privileges, 512 MiB memory, one CPU, 96 PIDs, 128 MiB file-size cap and 64 MiB scratch; command inside: `env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch TMPDIR=/scratch timeout 30 node node_modules/vitest/vitest.mjs run tests/unit/bounded-download.test.ts --cache=false`. Mount only src, tests/unit, node_modules, package.json under `/app` read-only.

## Actual-worker reproduction and limitations

```sh
# RED used the previously built ordinary image, before the source changes were rebuilt:
python3 deploy/native-scanner/verify-worker.py --downloads-only \
  --evidence /home/ubuntu/.hermes/cache/scratch/paperoffice-bounded-download-worker-red.json

# GREEN (offline cached dependency layers; no dependency downloads):
python3 deploy/native-scanner/build-worker-local.py
python3 deploy/native-scanner/verify-worker.py --downloads-only \
  --evidence /home/ubuntu/.hermes/cache/scratch/paperoffice-bounded-download-worker-green.json
python3 deploy/native-scanner/verify-checks.py
git diff --check
```

Retained actual GREEN JSON: `docs/BOUNDED_DOWNLOAD_EVIDENCE.json`.

The full native verifier was attempted twice and refused to start because available memory was below its unchanged **1550000 KiB** admission floor. No pilot processes were stopped and that floor was not lowered. Added explicit `--downloads-only` topology: ordinary actual worker + durable handler/pg-boss + disposable PostgreSQL 17 + real synthetic loopback HTTP provider, **native validator intentionally absent**, no successful staging claimed. This mode has its own 600000 KiB memory admission floor. The prior 12-case native acceptance remains historical, not a fresh full native rerun. Default full verifier now includes four extra download cases, but that combined 16-case native run remains a gate when memory is available.

| Actual-worker fixture | Readback |
|---|---|
| Oversized Content-Length, delayed body | QUARANTINED; socket closed; **zero body bytes sent** |
| Chunked/no Content-Length producer | QUARANTINED; producer cancelled after **1114112 bytes**, before its 4 MiB total |
| Gzip with truthful 1059-byte wire Content-Length, decoded body >1 MiB | QUARANTINED by decoded running-byte limit |
| Headers then stalled body | RETRY / TIMEOUT; socket closed; **32.16 s** including harness overhead, one resolution GET + one download GET |

All four assert zero staging-object delta, no staging key, zero extraction/sync jobs or extraction/Drive-folder/Sheets-row/sync records. Ordinary built image entrypoint is `node dist/worker.js`; synthetic provider uses production Meta adapter, not a live gateway. Unit tests cover lying Content-Length at the stream abstraction; real HTTP underdeclared length is protocol framing, not permission to pretend extra bytes belong to that response. Real gzip demonstrates why wire headers cannot replace decoded counting.

Disposable container/volume cleanup and exact unchanged pilot container IDs/start times read back. Fresh selected-field inspect of live API/worker/scheduler confirmed messaging-only true, sensitive intake false and a configured developer allowlist (value not printed). No pilot configuration writes/restarts, real documents, paid OCR/AI or Google writes. Maintain `LIVE_MESSAGING_ONLY=true`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false` and developer-only restrictions. No billing linkage verification claimed; free-trial alert budgets are not caps.

## Next numbered gates

2. Persistent global/contact staging byte/file quotas and cross-worker reservations; restart/crash reclamation, expiry cleanup, free-space reserve and bounded concurrency. Current per-download memory ceiling is not aggregate capacity admission.
3. Isolated image structure/pixel/frame/decompression bounds with real PNG/JPEG fixtures, plus approved signature-update/expiry alert operations and clean-host/load/exhaustion acceptance. HTTP gzip counting is not image decompression validation.
4. Application-level **€5 reservation cost guard before any paid OCR/AI**: durable atomic reservations, reconciliation and fail-closed exhaustion; verify actual billing linkage separately. No paid API enablement on the strength of a billing alert.
5. Separately verified current OpenWA real-media contract (including base64 envelope/decoded limits if applicable), fresh full native combined acceptance, approved Google-save synthetic slice and rollout authorization. P2.6/P6.4/P6.8 remain open.
