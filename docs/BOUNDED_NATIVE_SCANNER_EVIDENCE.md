# Bounded native-scanner slice — synthetic verification

## Outcome and boundary

Verified 2026-11-26 in isolated local containers, not in the running pilot. This is the native acceptance gate within `stageMedia`, not approval to enable document intake. No live config was edited, no pilot service was restarted, no public route was added, and no paid OCR/AI or Google mutation was performed. Existing dirty changes were preserved; the only added change to the already-dirty `src/runtime/providers.ts` is passing `MAX_FILE_BYTES`/`MAX_PAGES` to `NativeScanner`.

The existing pilot must retain `LIVE_MESSAGING_ONLY=true` and `DIRECT_SENSITIVE_MEDIA_ENABLED=false`. No mock OCR/AI fallback was added. The native intake test never constructs OCR, AI, Drive or Sheets adapters.

## Source findings and minimal change

- Existing lexical PDF page counting cannot see page objects inside compressed object streams. A real three-page object-stream PDF had zero lexical `/Type /Page` matches and was previously accepted by the native scanner with a two-page limit. Native acceptance now uses `qpdf --show-npages` after successful structural validation.
- `qpdf --check` accepts an encrypted PDF with an empty user password. Native acceptance now explicitly rejects encrypted PDFs via `--is-encrypted` before structural/page validation.
- Native scratch previously had no byte admission, free-space reserve or per-instance concurrency bound. It now rejects oversized buffers before scratch creation, checks available bytes against input size plus a 64 MiB default reserve, and admits one scan per instance. Storage-admission failure throws `SCANNER_STORAGE_UNAVAILABLE`; overlapping scans throw `SCANNER_BUSY`; capacity is released after failure.
- Runtime construction now supplies the existing validated file/page configuration. Defaults remain 15 MiB / 15 pages. Scratch directories retain existing mkdtemp privacy and 0600 files, and finally-block cleanup.

## Red → green evidence

Each changed behavior was tested before its implementation. Commands used the sandbox prefix `S` defined below.

| Focused invocation | Observed RED | GREEN |
|---|---|---|
| `S node_modules/.bin/vitest run tests/unit/native-scanner.test.ts --cache=false` (first test) | Expected OVERSIZE; got SCANNER_UNAVAILABLE from attempted native execution | 1 passed |
| `S node_modules/.bin/vitest run tests/native/scanner.test.ts --cache=false` (initial native test) | Real compressed three-page PDF returned PASSED with maxPages=2 | 1 passed |
| `S node_modules/.bin/vitest run tests/native/scanner.test.ts --cache=false -t 'empty user password'` | Real encrypted PDF returned PASSED | 1 passed, other case skipped by filter |
| Unit suite after adding scratch reserve test | Expected SCANNER_STORAGE_UNAVAILABLE; got SCANNER_UNAVAILABLE | 2 passed |
| Unit suite after adding concurrency test | Expected SCANNER_BUSY; got SCANNER_UNAVAILABLE (also reported an unawaited assertion because RED exited early) | 3 passed, no assertion warning |
| `S node_modules/.bin/vitest run tests/unit/native-scanner.test.ts --cache=false -t 'runtime construction'` | Configured maxBytes=4 ignored; attempted native execution on 5 bytes | Final unit file: 4 passed |

The first native attempt was blocked by missing ClamAV verification certificates inside the sandbox. After mounting only `/etc/clamav/certs` read-only, the page-limit test reached its intended RED assertion. No signature-download/network fallback was used.

## Final executed checks

`S` means `python /home/ubuntu/.hermes/cache/scratch/paperoffice-scan-sandbox.py`. The ephemeral launcher remains in the workspace for parent review. `S --database` joins only the network namespace of the separately created `paperoffice-native-slice-db` container; that container has `--network none`, no published ports and tmpfs-only PostgreSQL 17 data. The launcher does not mount the real repository `.env`, Git directory, deploy directory, home, cloud credentials or Docker socket.

| Exact command following prefix | Result |
|---|---|
| `S npm run typecheck` | exit 0 |
| `S npm run lint` | exit 0 |
| `S npm run build -- --outDir /scratch/dist` | exit 0; compiled output stays in disposable scratch |
| `S npm test -- --cache=false` | 22 files, 167 tests passed |
| `S --database node_modules/.bin/vitest run --config vitest.integration.config.ts --configLoader native --cache=false` | 23 files, 78 tests passed |
| `S --database node_modules/.bin/vitest run --config vitest.e2e.config.ts --configLoader native --cache=false` | 1 file, 2 tests passed |
| `S --database node_modules/.bin/vitest run tests/native --fileParallelism=false --cache=false` | 2 files, 9 tests passed; 151.78 s |
| `git diff --check` | exit 0 |

The passing unit suite emits an existing `TypeError: pool.query is not a function` from the unrelated retired transport logging fixture in `tests/unit/live-pilot-allowlist.test.ts`. It was not changed in this slice; passing tests do not mean stderr was pristine.

### Native coverage

ClamAV 1.5.4, local signature DB 28194; qpdf 12.3.2; Node container 26.13.1.

- Actual harmless structurally valid blank PDF and one-pixel PNG accepted by real configured `clamscan`; plaintext scratch removed.
- Standard harmless EICAR antivirus test bytes rejected with MALWARE_SIGNATURE. This test directly exercises the scanner port; it does not claim those bytes are a valid image or student document.
- Malformed PDF rejected; compressed over-page PDF rejected; empty-password encrypted PDF rejected.
- Missing validator, missing scanner/daemon and native scan timeout deny acceptance; cleanup checked on missing-validator and timeout branches.
- Actual `stageMedia` + native scanner + AES-GCM filesystem storage + PostgreSQL path tested with five synthetic cases: accepted PNG, malformed PDF, oversize bytes, unavailable scanner, and unavailable scratch reserve. Accepted encrypted bytes decrypt exactly to the fixture; rejected cases have no staged object, scan state remains PENDING on infrastructure failure or QUARANTINED on content/size rejection. Tests read back zero extraction, sync, Sheet-row, Drive-folder and outbox records; owner-gate status remains unchanged.

### Isolation and reproduction details

Launcher uses existing local `node:26.13.1-bookworm-slim`, with read-only source/tests/migrations/scripts/config/package/node_modules mounts; read-only native binaries, `/usr/lib/x86_64-linux-gnu`, ClamAV signatures and public verification certificates. No image pull or dependency installation was required. Controls: UID/GID 1000, capabilities dropped, no-new-privileges, one CPU, 2 GiB memory, 96 PIDs, 128 MiB file-size limit, 240 s wall-clock launcher timeout, 128 MiB noexec/nosuid tmpfs `/scratch`. Environment starts with `env -i` and only explicit PATH/HOME/TMPDIR/XDG_CACHE_HOME, native-test flags, and the disposable synthetic database URL. PostgreSQL has 384 MiB RAM, one CPU, 64 PIDs and 128 MiB tmpfs data; no pilot/development database is used. Native tests run serially.

The native test command intentionally configures `CLAM_BINARY=/usr/bin/clamscan`: the host/default `clamdscan` reports missing `/var/run/clamav/clamd.ctl`, and the isolated sandbox also deliberately has no daemon socket. Successful daemon-backed production scanning is **not verified**. This override is test-only; production still defaults to clamdscan and fails closed rather than falling back.

The disposable database was created with the following command (synthetic password only), then readiness was checked with `sudo -n docker exec paperoffice-native-slice-db pg_isready -U synthetic -d paperoffice_native`:

```sh
sudo -n docker run -d --name paperoffice-native-slice-db --network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 64 --memory 384m --cpus 1 --user postgres --tmpfs /var/lib/postgresql/data:rw,nosuid,size=128m,uid=70,gid=70 --tmpfs /var/run/postgresql:rw,nosuid,size=4m,uid=70,gid=70 -e POSTGRES_USER=synthetic -e POSTGRES_PASSWORD=synthetic-only -e POSTGRES_DB=paperoffice_native postgres:17-alpine
```

After verification, `sudo -n docker rm -f paperoffice-native-slice-db` removed only this test database. `sudo -n docker container ls -a --filter name=paperoffice-native-slice-db --format '{{.Names}}'` returned no names, confirming cleanup. Pilot containers were not touched.

Initial PostgreSQL tmpfs startup failed because ownership was root; recreating only the disposable test container with uid/gid 70 (the image's postgres UID, verified by `id postgres`) fixed it. The default Vitest config bundler attempted to write `.vite-temp` on a read-only mount; `--configLoader native --cache=false` avoided that write. Neither issue required touching the live pilot.

## Explicit remaining work / no broad completion claim

- This class invokes tools, not an OS sandbox. Deployment must isolate scanners away from application secrets and verify daemon permissions/protocol, packaging and resource limits. No scanner deployment was performed.
- Byte checks occur after existing download buffering. Webhook-body limits, streaming bounded downloads, global/per-contact staging quotas, staging-disk reservation and streaming encryption remain open. Scratch reserve is an admission snapshot, not an atomic whole-volume reservation or a persistent staging quota.
- One scan per instance is not cross-process/global coordination. Scanner DB memory/concurrency/load benchmarks remain open.
- MIME preflight and PDF page-count metadata still use the old lexical estimator; native mode now independently enforces the real maximum but does not repair downstream page-count metadata. Image decompression/pixel limits and image structural validation remain open.
- Ordinary full-live configuration still requires separate review of mock/native scanner enforcement; this slice only hardens explicitly selected native mode. The live messaging-only guard remains intact and disables media/extraction/permanent effects.
- No WhatsApp media download, paid extraction, document confirmation→Google save, owner-specific demo routing, production launch, broad P2.6/P6.4/P6.8 completion, crash matrix or off-host recovery claim.
