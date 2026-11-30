# Actual worker → isolated native validator acceptance

## Scope and result (2026-11-26)

**The ordinary runtime image running `node dist/worker.js` passed synthetic intake acceptance. This is not a live-pilot attachment rollout.** This continues and supersedes the application-wiring deferrals in `PACKAGED_NATIVE_SCANNER.md`; its tool provenance and signature-update contract still apply.

The interrupted implementation was inspected and resumed, not assumed complete. Existing changes were preserved. New acceptance assertions cover independently killed AV, AV restart with stale socket, independently killed PDF service, a paused/nonresponsive PDF service, exact unsafe verdicts and rejected-object absence. No live restart, production record access, paid OCR/AI request or Google mutation was performed. Billing alert budgets are not spending caps; paid services remain off.

## Boundary and implementation

- `src/security/isolated-scanner.ts`: bounded bytes-only HTTP over a deployment-owned Unix socket; no document path or URL transport. Response capped at 1024 characters, allowlisted verdicts, absolute 25-second deadline. Worker holds application credentials; native tools never run there when the isolated socket is selected.
- `src/security/validator-service.ts`, `src/validator.ts`: separate no-secret/no-network process, Unix listener chmod 0660, one active scan per service and at most eight connections; bounded request headers/body/time. Native calls have five-second per-command deadlines; real qpdf checks encryption, structure and parsed page count. Client and service both enforce byte/page ceilings (the smaller configured/requested ceiling wins).
- `src/runtime/providers.ts`: native scanner selects this transport with `SCANNER_SOCKET_PATH`. `src/config.ts` forbids full-live **attachment-enabled** mode unless native mode and an absolute socket path are configured. Messaging-only mode remains supported without a scanner socket; disabled attachment intake is not forced to connect a validator.
- Existing standalone daemon uses private clamd INSTREAM, separate plaintext scratch, signature startup and per-call freshness checks. PDF parser receives neither application keys nor database/cloud configuration, application staging, repo or Docker socket.
- `deploy/native-scanner/build-worker-local.py` builds the **unchanged ordinary Dockerfile runtime target** using an explicit source-only context, excluding `.env`, keys and application data. `Dockerfile.validator` copies only compiled parser/validator modules into the native image. Its tiny ESM package metadata avoids inheriting the application's dependencies/configuration.
- `deploy/compose.native-intake.yaml` is an **opt-in base-compose override**, not the pilot stack. It supplies the worker socket mount and private scanner/validator service topology without enabling attachments. Before any future full-live stack launch, supply the same native mode/socket configuration to API/scheduler config loaders too; they do not need tool binaries. Review inherited base app security/network/key mounts separately. Compose syntax validation is not a full stack rollout or a readiness attestation.

## Reproduction

Prerequisites: existing local Node 26.13.1 and PostgreSQL 17 Alpine images, local dependencies and native scanner image; installed compatible native tools, public ClamAV verification certificates and a still-fresh signature snapshot for rebuilding the native image. Builds run offline using already cached dependency layers; a clean host without these cached dependencies is not covered.

```sh
# Rebuild standalone image only if needed; see its provenance/update runbook.
python3 deploy/native-scanner/build-local.py
python3 deploy/native-scanner/build-worker-local.py
sudo -n docker build --network=none --pull=false \
  -f deploy/native-scanner/Dockerfile.validator \
  -t paperoffice-validator:local deploy/native-scanner

# Deliberate RED: validator absent; benign acceptance MUST fail with RETRY,
# not SUCCEEDED. This command intentionally exits nonzero and cleans up.
python3 deploy/native-scanner/verify-worker.py --red \
  --evidence /home/ubuntu/.hermes/cache/scratch/paperoffice-worker-intake-red.json

# GREEN: real ordinary built worker, PostgreSQL, pg-boss, staging, clamd/qpdf.
python3 deploy/native-scanner/verify-worker.py \
  --evidence /home/ubuntu/.hermes/cache/scratch/paperoffice-worker-intake-evidence.json

# Reproducible combined source checks in a separate offline bounded sandbox.
python3 deploy/native-scanner/verify-checks.py

# Configuration rendering only; does not create/restart any service.
sudo -n env -i PATH=/usr/bin:/bin POSTGRES_DB=synthetic \
  POSTGRES_USER=synthetic POSTGRES_PASSWORD=synthetic-only \
  SCANNER_SIGNATURE_DIR=/var/lib/clamav \
  docker compose -f compose.yaml -f deploy/compose.native-intake.yaml config --quiet
git diff --check
```

Both verifiers create uniquely named disposable resources and remove only those names. Worker verifier compares exact pilot container IDs/start times before/after and reads back container/volume removal. Unit/integration verifier uses its own PostgreSQL namespace and never the pilot database. Native processing uses selected mounts, no public ports, no external network, non-root UIDs, read-only roots, dropped capabilities, no-new-privileges, tmpfs byte limits, CPU/memory/PID/file-size limits and bounded command timeouts. Worker/fixture provider share only the disposable database's isolated loopback namespace. Synthetic credentials/keys exist only in the disposable app/fixture sandbox; they are not mounted into either native service. At least 1550000 KiB available memory is required before the combined native acceptance to avoid starving the pilot.

## Fresh evidence

`WORKER_NATIVE_INTAKE_EVIDENCE.json` is the actual machine-readable successful run, not an illustrative response. It records image IDs, entrypoints, environment **names only**, mount destinations, limits, database observations and cleanup/pilot invariants. Its historical run-specific opaque IDs are synthetic.

The real handler accepts synthetic consent, creates a gated application, then receives each attachment through `handleInboundMessage`. The harness publishes its durable opaque job reference to real pg-boss; the separate ordinary worker resolves/downloads via the production Meta media adapter from a loopback-only fixture provider and executes actual ingest/staging. It is **not** a factory-only or direct `stageMedia` test. The fixture provider is synthetic Meta-compatible HTTP, not live OpenWA or an external webhook delivery. Application remains `AWAITING_OWNER_APPROVAL` to prevent extraction/permanent effects.

| Fixture / failure | Actual worker result |
|---|---|
| Valid PDF, valid PNG; clean PDF after AV restart | SUCCEEDED / STAGED / PASSED; encrypted object round-trips exact original bytes |
| Malformed PDF | QUARANTINED / PDF_VALIDATION_FAILED |
| Three-page compressed object-stream PDF against two-page limit | QUARANTINED / TOO_MANY_PAGES |
| Empty-user-password encrypted PDF | QUARANTINED / CORRUPT_OR_ENCRYPTED |
| Harmless EICAR embedded in PDF | QUARANTINED / MALWARE_SIGNATURE |
| File exceeding 1 MiB fixture ceiling | QUARANTINED / OVERSIZE |
| Expired disposable signature header while AV engine stays loaded | RETRY / RECEIVED / PENDING, no staging key |
| SIGKILL AV with validator alive | RETRY, no staging key |
| Pause validator (socket present but nonresponsive) | RETRY, no staging key; measured 26.97 seconds including harness overhead |
| SIGKILL validator with AV independently healthy | RETRY, no staging key |

All 12 cases passed. Every case asserted two production-provider GETs, zero unexpected provider calls, zero extraction/sync jobs and zero extraction/sync/Sheets-row/Drive-folder records. Rejections/outages added zero staging objects; accepted objects are ciphertext at rest. Outages use the existing generic ledger `PROCESSING_ERROR`; they are not successful ingestion or permanent rejection. No scheduler is running in this acceptance, so delayed retries do not race subsequent fixture-provider servers.

Native daemon peak was 1037213696 bytes in this run, under its 1536 MiB cap; this is not representative load benchmarking. Validator cap is 256 MiB, app 384 MiB, PostgreSQL 256 MiB; native services have NetworkMode=none, no published ports, no app environment variables or app mounts. Assertions inspect those exact containers, not merely Compose text.

Fresh combined checks: typecheck, lint and build exit 0; unit **23 files / 171 tests**, integration **23 files / 78 tests**, e2e **1 file / 2 tests**, all pass. Existing unrelated retired transport unit fixture still prints `TypeError: pool.query is not a function`; assertions pass but stderr is not pristine. Prior transcript records transport/config/service test-first RED→GREEN cycles; resumed acceptance freshly demonstrated absence RED, rebuilt images and successful GREEN.

Live worker readback confirmed `LIVE_MESSAGING_ONLY=true`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false` and configured developer allowlist (value never printed). Pilot IDs/start times unchanged; all named disposable resources removed. Images are retained local evaluation artifacts, not production release pins. No commit or push.

## Bounded-download continuation

STEP ONE now adds bounded streamed binary download admission and four actual-worker real HTTP failure cases. See `BOUNDED_DOWNLOADS.md` and `BOUNDED_DOWNLOAD_EVIDENCE.json` for exact new scope/RED→GREEN and the memory blocker on a fresh combined native run. Historical results below remain historical; current Easy API attachments remain disabled and persistent quotas/image safety are not implemented.

## Explicitly not done (at this historical slice)

P2.6/P6.4/P6.8 remain open for their broader criteria. No streaming download/encryption, persistent global/contact quotas, cross-worker distributed reservations, image structural/pixel/decompression validation, approved signature-update automation/alerts, clean-host installation, automatic unhealthy-container recovery, host reboot, representative load/exhaustion tests, real gateway media contract, paid provider hard cap or full live Google-save slice is claimed. Current media download still buffers before scan; this slice is bounded native validation, not a complete streaming admission defense. A valid tiny PNG passing AV is not a general image-decoding safety guarantee. Full-live providers can perform paid/write work once other gates release: that is why the existing messaging-only deployment and attachment-disabled flag must remain unchanged until separately approved.
