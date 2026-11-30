# STEP TWO — persistent staging admission and isolated image safety

## Delivered boundary

Synthetic/local only. No pilot configuration, deployment, service restart, real document, paid OCR/AI request or Google mutation. Keep the existing pilot `LIVE_MESSAGING_ONLY=true`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false` and developer allowlist. P2.6/P6.4/P6.8 remain open.

### Persistent quotas

`0005_staging_quota.sql` and `src/repositories/staging-quota.ts` add durable PostgreSQL ciphertext reservations. The ordinary `worker.ts` → processor → `stageMedia` path reserves **before provider resolution/download**. Admission, finalization and reclamation share a PostgreSQL advisory transaction lock across processes. A reservation charges the worst permitted original size **plus 28 AES-GCM envelope bytes**, not an untrusted Content-Length. Stored charges remain conservative rather than shrinking to actual file size.

Defaults (all workers sharing a staging volume must use the same database/configuration):

| Setting | Default |
|---|---:|
| `STAGING_GLOBAL_BYTES` | 10737418240 |
| `STAGING_GLOBAL_FILES` | 10000 |
| `STAGING_CONTACT_BYTES` | 134217728 |
| `STAGING_CONTACT_FILES` | 32 |
| `STAGING_MIN_FREE_BYTES` | 67108864 |
| Concurrent pending reservations, shared across intake/OCR | 2 |
| Pending reservation lifetime | 5 minutes |
| Scheduler reconciliation interval | 60 seconds |

Contact attribution comes from the durable originating inbound message, not a request-supplied contact. Original references present at migration are backfilled. Physical filesystem inventory includes legacy/orphan/partial files in global admission and rejects symlinks/nonregular entries; filesystem/statfs errors fail closed. Pending bytes and file counts are added to physical inventory, with a conservative durable-charge floor. Disk reserve is checked before download **and again under the finalization lock before encryption/storage**. This cannot reserve disk against unrelated host processes; representative DB/WAL/disk-pressure acceptance remains open.

Finalization checks the unexpired reservation before any file write and commits the STORED charge with the document metadata. Each attempt has a unique opaque storage generation, preventing a reclaimed old downloader from overwriting a later attempt's key. A normal pre-write rejection releases immediately. Exceptions keep their durable charge until expiry/reconciliation; no age-only quota decrement. Reconciliation unlinks original/partial orphan ciphertext before deleting the charge, skips all document/extraction references, and treats repeated deletion/release as harmless. Referenced pending syncs are preserved. A replay after completed staging reuses the existing passed object without another download or reservation.

The production extraction path also reserves a **32 MiB + 28 byte** derivative allowance before OCR. OCR JSON is capped at 32 MiB and written only during fenced metadata finalization, rather than leaving an unreferenced early write while AI/classification is running. Unknown-classification returns release their unused reservation. Expired/post-sync derivative cleanup clears OCR/result references and reclaims their charges; unresolved sync derivatives remain held. This storage admission is **not** the future €5 financial reservation guard, and does not enable paid providers. JSON serialization and accepted original encryption still use bounded whole buffers; this is not streaming encryption.

Crash/restart tests cover independent process admission, process exit/restart, SIGKILL after encrypted write but before commit, durable pending charges, partial/orphan unlink, stale-token refusal, referenced preservation, and repeated cleanup. PostgreSQL and files are not one distributed transaction: failover/connection-loss, power-loss/fsync, full-host reboot and multi-host filesystem behavior are not claimed exhaustively tested. Use this single shared-root/database boundary, not uncoordinated writers. Before rollout, exercise those remaining failure/capacity cases and reconcile missing restored files; do not manually DELETE quota rows while objects/writers remain.

### Image parser boundary

The credential-bearing worker still sends bounded bytes over its deployment-owned Unix socket. No Pillow/native image parser runs in the worker. `NativeScanner`, inside the secret-free validator image, invokes `/opt/image-python/bin/python3.14 -I /validator/image-validator.py` with an explicit safe subprocess environment. Missing tools, resource termination and timeout fail closed; invalid/unsupported images return allowlisted `IMAGE_VALIDATION_FAILED`.

- Accept only explicit PNG/JPEG Pillow plugins and a single frame; no animation/APNG or unknown MIME fallback.
- Maximum dimension 10000, nominal pixel ceiling 20000000, and the stricter conservative raster allowance `width * height * 16 <= 64 MiB`. These are hard validator policy caps, not a claim that headers prove memory safety.
- PNG additionally validates bounded chunk count, lengths, CRCs, IHDR/IDAT/IEND layout, supported color/depth/compression/filter/interlace, and exact inflated scanline bytes (including Adam7 pass sizes). `zlib.decompressobj(..., max_length=expected+1)` denies excess output, incomplete streams, concatenated/trailing compressed streams. Ancillary metadata is bounded; compressed PNG text/ICC and animation chunks are unsupported and denied.
- Pillow `verify()` is followed by reopening and actual `load()` under hard **192 MiB address-space**, **3 CPU-second**, zero output/core-file limits and a **5-second subprocess deadline**. The separate validator container has a 256 MiB cap and one active request. A parser limit/bug can therefore deny a file rather than consume worker secrets or unrestricted memory. Valid inputs with unsupported metadata may require a clean re-export; no silent format conversion occurs.
- The important regression: Pillow verify/load alone accepted a tiny IHDR with an IDAT stream expanding to 8 MiB. The new bounded exact scanline decompression rejects it, both directly and through the ordinary worker. Dimension-header checks alone were insufficient.

`build-image-tools.py` packages only the installed offline Python stdlib/Pillow/native-library closure into `paperoffice-image-tools:local`; no environment, repository credentials or application data are copied. `Dockerfile.validator` inherits those tools and copies only selected compiled validator modules. No package installation/network fetch. These local evaluation images are not reviewed production release pins or a clean-host installation claim. Build the image-tools layer before the validator/standalone native client.

## Test-first evidence

Real observed REDs before fixes:

1. Image AV-only scanner returned PASSED when the image decoder was absent; the new scanner path fails closed.
2. Legacy objects + multiple pending reservations admitted a fifth file against a four-file budget; corrected pending file counting rejects it.
3. A third independent-contact pending operation was admitted; shared concurrency admission now rejects with STAGING_BUSY.
4. Completed staging replay tried another reservation and hit STAGING_QUOTA; it now reuses the stored object without provider access.
5. Deleting an already removed object raised ENOENT; deletion is now idempotent (other filesystem errors still propagate).
6. Disk-reserve deterioration during download still allowed ciphertext storage; finalization now rechecks it before writing.
7. Extraction ignored derivative storage exhaustion and ran mock OCR; it now reserves before OCR and denies with zero provider work.
8. Expired derivative bytes and their charge remained referenced; retention now deletes/clears/releases them while preserving unresolved-sync OCR.
9. Tiny-header PNG with oversized inflated IDAT passed real Pillow decoding; bounded exact PNG inflation now rejects it.

Initial new quota-module import/typecheck failed before implementation as well; that is not presented as an independent behavioral assertion. Independent-process tests initially hit the sandbox PID budget because each tsx CLI started extra workers; direct `node --import tsx`, one V8 pool thread, UV_THREADPOOL_SIZE=1 and GOMAXPROCS=1 fixed the harness without raising its 96-PID cap.

## Reproduce

```sh
# Runs offline builds, fresh bounded source checks and both actual-worker slices.
# Attempts full native acceptance only above the unchanged 1550000 KiB floor.
python3 deploy/native-scanner/verify-step-two.py

# Targeted RED/GREEN loop (fresh disposable DB every invocation):
python3 deploy/native-scanner/verify-checks.py --command \
  'node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts --configLoader native --cache=false tests/integration/staging-quota.test.ts tests/integration/phase2-media.test.ts tests/integration/phase3-extract.test.ts tests/integration/phase6-retention.test.ts'

python3 deploy/native-scanner/verify-images.py
python3 deploy/native-scanner/verify-worker.py --images-only --evidence "$TMPDIR/po-image-worker.json"
python3 deploy/native-scanner/verify-worker.py --downloads-only --evidence "$TMPDIR/po-download-worker.json"
git diff --check
```

Selected read-only source/tool mounts only; no `.env`/credential directories or Docker socket in fixture execution. Source checks have their own PostgreSQL 17 in a no-external-network namespace, explicit synthetic-only environment, nonroot UID, CPU/memory/PID/file-size/wall-clock limits and size-limited scratch. Actual worker and loopback provider share only the disposable database network namespace. Decoder containers have no network, app environment, app/staging/repository mounts or public ports. Names are unique; cleanup removes only the exact disposable names and verifies absence. Pilot IDs/start times are compared before/after; selected live restrictions are read back without emitting credentials or allowlist values.

## Verification and remaining gates

See actual machine-readable `STAGING_IMAGE_EVIDENCE.json` (not illustrative). Fresh typecheck/lint/build and regression suites pass; the existing unrelated retired transport fixture still emits `TypeError: pool.query is not a function` although assertions pass. Source counts and actual fixture results are retained in that JSON.

The `--images-only` actual-worker topology deliberately substitutes **`/bin/true` as the AV fixture**, while executing the real isolated image decoder. It is never a production config change and is explicitly **not a fresh ClamAV/signature/native acceptance**. Valid PNG/JPEG ciphertext round-trips, invalid/huge/budget/excess-IDAT images quarantine, and aggregate quota saturation denies before any provider GET. Four download failure cases are rerun separately with the native validator absent. No extraction/sync/Drive/Sheets records occur in either actual-worker slice.

The fresh full native run remains blocked when available memory is below **1550000 KiB**; do not lower the floor or stop the pilot to fit it. Historical AV/PDF/signature evidence remains historical. A full native matrix, clean-host/boot/load/exhaustion acceptance, approved signature update/expiry alerts, actual current OpenWA media contract, durable **€5 pre-paid-work** financial reservations/reconciliation, billing-linkage verification and separately approved synthetic Google-save/live rollout remain gates. No broad phase checkbox is completed by this slice.
