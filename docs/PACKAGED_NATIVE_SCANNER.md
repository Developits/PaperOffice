# Private packaged native scanner: evidence and operator runbook

## Follow-on application integration

The standalone-packaging results below are historical scope, not the current limit of integration. See [WORKER_NATIVE_INTAKE.md](WORKER_NATIVE_INTAKE.md) and its actual JSON evidence for the subsequent no-secret Unix AV/PDF service boundary and ordinary built `dist/worker.js` container acceptance. That follow-on supersedes the application-wiring/native-enforcement deferrals below, **not** the signature-update contract or remaining streaming/quota/image/load requirements. Live attachments remain disabled.

## Verified scope (2026-11-26)

This adds a standalone ClamAV daemon image/service and a reproducible disposable native verification environment. It does **not** deploy or restart the live pilot. Existing allowlists, messaging-only flags, maintenance ingress, health timers and backups were not changed. No OCR, AI, Google calls, actual student files, host service changes or external signature downloads were performed.

### Root cause, before implementation

`clamdscan --version` found ClamAV 1.5.4 but reported the missing `/var/run/clamav/clamd.ctl`. `systemctl show clamav-daemon` returned inactive/dead, enabled, Result=success, ExecMainStatus=0. Bounded unit history showed a clean systemd stop at 07:40 UTC, not a binary failure, socket permission failure or engine crash. Earlier peak daemon memory was 979.1 MiB. The host service was deliberately left stopped; its restart is not the fix implemented here. The ordinary application Dockerfile also has no native tools or private daemon socket. Previous clamscan success therefore did not establish daemon deployment readiness.

### Artifacts

- `deploy/native-scanner/Dockerfile`: standalone tool image, non-root UID/GID 1000, clamd entrypoint, freshness-aware healthcheck.
- `deploy/native-scanner/build-local.py`: offline packaging of explicitly selected installed clamd/clamdscan/qpdf binaries, their `ldd` library closure and public ClamAV verification certificates. It copies no host configuration, signatures, secrets, source repository or Docker socket into the image. Uses the already-local Node 26.13.1 image, no pull/install/network. Linux/x86-64 and trusted compatible installed distribution tools are prerequisites; this is not a clean-host installer or a reproducible cross-distribution build.
- `deploy/native-scanner/clamd.conf`: private Unix socket, one thread, queue two, 16 MiB stream/file limit, 64 MiB recursive scan size, recursion 8, files 256, 15-second engine time limit and limit/encryption alerts. No TCP listener. Serial database reload avoids duplicate engines.
- `deploy/native-scanner/clamdscan`: production PATH wrapper forcing INSTREAM over the private socket. The daemon cannot read client 0600 filenames or scratch namespace. Per-call seven-day maximum daily-database age uses a bounded 512-byte header read, not mtime or a full database allocation; invalid/missing/future metadata exits 2. There is no clamscan/mock fallback.
- `deploy/native-scanner/compose.yaml`: standalone daemon-only deployment template, never included by pilot Compose. No network or published ports; read-only filesystem and signature snapshot; dropped capabilities/no-new-privileges; 1536 MiB, 0.75 CPU, 48 PIDs, nofile 128, file size 128 MiB; private 96 MiB scratch and 1 MiB Unix-socket tmpfs volume. Bounded on-failure restart policy is a template, not activated live.
- `deploy/native-scanner/verify.py`: disposable daemon plus separately isolated client; selected read-only source/tooling mounts, no `.env`, home, cloud keys, app storage, host socket or broad repository mount. Daemon and client share only a public-signature snapshot and Unix-socket volume, **not plaintext scratch**. Client has empty allowlisted environment, 512 MiB RAM, 0.75 CPU, 64 PIDs, 128 MiB noexec scratch and 128 MiB file-size limit. Each executed command has a 240-second outer timeout. Cleans and reads back disposable container/socket removal.
- `tests/native/packaged-scanner.test.ts`: exercises `loadConfig` → **production `buildRuntimeProviders`** → default native scanner with the packaged PATH tools, including runtime denial during outage and database expiry. No mock scanner, test-only clamscan substitution or direct host daemon is used.

Built image: `paperoffice-native-scanner:local`, ID `sha256:145408a190fafa98d6d55384afd7ee9b3ccf6eb519b2fd741e4ea35c7a760a2f`. This local mutable tag is an evaluation artifact, not an approved production release pin. Package/database versions: ClamAV 1.5.4, qpdf 12.3.2, daily DB 28194.

## Reproduction and actual results

From the repository, with existing noninteractive sudo Docker access:

```sh
python3 deploy/native-scanner/build-local.py
python3 deploy/native-scanner/verify.py
sudo -n env -i PATH=/usr/bin:/bin SCANNER_SIGNATURE_DIR=/var/lib/clamav \
  docker compose -f deploy/native-scanner/compose.yaml config --quiet
git diff --check
```

The initial new runtime test was run in the prior isolated tool environment **before packaging** and failed with `SCANNER_UNAVAILABLE`, as expected. The successful packaged run did not alter the native scanner class or substitute its implementation. Packaging directives were implemented as one configuration slice; this is not a claim that every directive independently received a red/green test.

Latest complete verifier run:

| Executed inside bounded private client | Result |
|---|---|
| `vitest run tests/native/packaged-scanner.test.ts tests/native/scanner.test.ts --cache=false --fileParallelism=false -t '^(?!.*configured clamd daemon is unavailable).*'` | 8 passed, 1 deliberately skipped until outage phase |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run build -- --outDir /scratch/dist` | exit 0, output disposable |
| `npm test -- --cache=false` | 22 files, 167 passed |
| Packaged production-runtime test after SIGKILL, `EXPECT_SCANNER_UNAVAILABLE=1` | 1 passed (denied) |
| Existing native daemon-unavailable test, after SIGKILL | 1 passed; other cases filtered |
| Packaged runtime test after restarting **only the disposable** daemon with same stale socket volume | 1 passed (accepted) |
| Packaged runtime test with expired disposable daily header while engine remains loaded | 1 passed (denied) |
| Restart disposable daemon with expired snapshot | nonzero startup exit, asserted |
| Compose config validation / diff whitespace check | exit 0 |

Coverage with actual clamdscan/qpdf: synthetic valid PDF and PNG accepted; standard harmless EICAR rejected; malformed, compressed over-page and empty-user-password encrypted PDFs rejected; missing qpdf and one-millisecond timeout fail closed. Plaintext cleanup checked by existing native tests. Runtime factory acceptance, outage denial, stale-socket process recovery and continued per-call signature expiry denial all ran in separate containers. Exact socket readback was `660 1000 1000`; scratch `700 1000 1000`; daemon identity `uid=1000(node) gid=1000(node)`. NetworkMode=none, no published ports, read-only rootfs, memory and capability configuration were read back and asserted. Latest observed daemon cgroup `memory.peak` was **1126928384 bytes**; this is a tiny synthetic run, not a representative capacity or concurrent-load benchmark.

Known pre-existing unit stderr remains: `TypeError: pool.query is not a function` in the retired transport logging fixture. All unit assertions passed; stderr was not pristine. No database integration/e2e suites were rerun in this packaging-only change; prior slice results are not relabelled as fresh evidence. All disposable verification containers and socket volumes were removed; only the local image remains. Five existing pilot containers stayed running, with no restart commands addressed to them.

## Local signature-age operator check

A subsequent read-only CLI now reports fresh/warning/expired/invalid states and meaningful exit codes, warning at two days before the unchanged seven-day AV denial. See [SIGNATURE_AGE_MONITOR.md](SIGNATURE_AGE_MONITOR.md) for commands, synthetic RED/GREEN evidence and limits. It does not install updater networking, scheduled alert delivery, change the wrapper or authorize live attachments.

## Subsequent controlled offline snapshot tooling

[CONTROLLED_SIGNATURE_UPDATES.md](CONTROLLED_SIGNATURE_UPDATES.md) adds an offline signed-CVD preparation/selection CLI, failure-preserving snapshots and an explicit manual handoff to this packaging's existing `SCANNER_SIGNATURE_DIR`. It does not activate fetching, timers, services or live reload, and does not supersede the coordinated daemon/client acceptance contract below.

## Update, failure and recovery contract

The scanner intentionally has **no updater networking** and a read-only signature snapshot. Do not run freshclam inside the attachment-processing sandbox or grant it outbound access. A separately approved trusted update workflow must fetch signed databases, verify them with matching ClamAV certificates/engine, and promote a new immutable versioned snapshot. Aim for daily updates and alert well before the hard seven-day denial threshold. The seven-day maximum is not a claim that daily update operations or alerting are installed.

Mount the **same immutable snapshot** read-only in daemon and client. Never update a mounted snapshot in place or independently swap only client metadata: a fresh header beside an old loaded engine would not prove updated scanning. Recreate the reviewed isolated scanner/client deployment against the new snapshot, wait for readiness, run harmless PDF/PNG plus safe EICAR checks, then authorize routing. Retain the previous known-good **still-fresh** snapshot for coordinated rollback. Do not roll back to expired signatures or disable validation to regain availability.

`FailIfCvdOlderThan 7` denies stale startup; the client wrapper also denies expiry after engine startup. Health failure alone does not restart an unhealthy running Docker container. `on-failure:3` addresses process exit only and is not a watchdog, guaranteed recovery or alert destination. SIGKILL/stale-socket recovery was exercised with explicit disposable restart, **not** host boot, automatic backoff or engine OOM tests. Missing DB, stale DB, permissions, socket outage, timeout or exhausted memory must leave native intake unavailable/quarantined, never saved and never mocked. Operator may restore a verified fresh snapshot and requeue only after explicit review; never blindly replay uncertain external effects.

## Deployment blockers and explicit deferrals

**Do not enable sensitive intake from this document.** The service template packages the daemon and tools, and production runtime *construction* is exercised in the isolated client. It does not modify the ordinary application Dockerfile or wire/recreate API/worker/scheduler, and does not start full production entrypoints against a database. Future reviewed deployment must select the packaged tools/wrapper in the actual client image/PATH, mount matching snapshot and socket with UID/GID 1000, keep qpdf in a no-secret bounded parser runtime, and attest the live runtime configuration. The existing general full-live mock/native configuration loophole is not changed here. Thus a complete remotely isolated validator transport and production-native enforcement remain **open**, not hidden by passing fixture tests.

No whole-download streaming, global/contact staging quotas, atomic global scratch reservation, cross-process scanner admission, streaming encryption, image structure/pixel/decompression bounds, billing cap or Google-save vertical slice is claimed. qpdf is real and bounded by the isolated client container in these tests; this does not establish parser isolation from secrets in an ordinary future worker deployment. Update automation, signature freshness alerts, clean-host installation, off-host recovery, full resource exhaustion/load tests, integration/e2e reruns and actual production deployment remain separate work. P2.6/P6.4/P6.8 stay unchecked.
