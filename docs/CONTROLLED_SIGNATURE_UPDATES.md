# Controlled offline signature snapshots — manual deployment handoff

## Scope and trust boundary

`deploy/native-scanner/signature_update.py` prepares and promotes **offline** signature snapshots. It does not download, run freshclam, alter installed databases, signal/restart a daemon, enable attachments, reload a loaded engine, schedule jobs, or send alerts. `current` means **selected on disk**, not running/healthy/known-good in a live deployment. Engine acceptance is a separate approval gate. The existing memory admission floor and all live pilot restrictions are unchanged.

Run as a dedicated trusted updater identity on Linux, with trusted `/usr/bin/sigtool` and the installed root-owned `/etc/clamav/certs`. Do not accept a certificate directory, executable, shell command or trust anchor from a candidate. The candidate directory may be populated by a separately approved fetch step; network fetching is deliberately not implemented here. A failed/partial fetch simply leaves an incomplete candidate, which cannot prepare. Do not point a downloader at the store or at a mounted database directory.

For future operations, run verification in a no-network, no-secret, resource-bounded updater environment containing Python, sigtool and trusted certificates, separate from document processing. The Python CLI itself is **not** an OS sandbox. Native parser fixtures in this change run in the separate bounded smoke container, never directly against the host parser. No updater environment/service is installed by this change.

The store and its parents must be owned/administered by the updater/root and inaccessible to untrusted writers. The code rejects symlinked directory components, exposed group/world-writable parents, wrong-owner store chains, unsafe lock files, nonregular/FIFO/symlink/hardlinked or group/world-writable inputs. A private updater-owned ancestor permits writable descendants inaccessible to other identities. The trusted owner/root can chmod and modify its own files; mode-based immutability is not protection from a compromised updater. Do not share its UID or grant the scanner write access to the store. Filesystem ACLs/mount administration are trusted operator responsibilities; this is not an adversarial-root defense. Use a local filesystem with working flock, fsync and atomic rename, not NFS/object/FUSE storage with unverified semantics.

## Required database policy

- Exactly `daily.cvd`, `main.cvd`, `bytecode.cvd` and their matching `<name>-<header-version>.cvd.sign` files are copied into each snapshot. Extra source files are ignored, never promoted. Extra snapshot files are rejected. There is no CLD/unsigned/local/custom database fallback. An operator with only CLD must obtain approved signed CVD artifacts separately; renaming CLD is not a supported conversion.
- Every DB must pass installed `sigtool --verify` against trusted ClamAV certificates **and** `sigtool --info` for CVD archive/payload integrity, both at preparation and again immediately before promotion. Nonzero, missing executable, timeout, missing certificate or signature fails closed. Commands have 120-second deadlines, discarded native output, no shell and an explicit minimal environment. These checks do not load an engine or establish compatibility with every future engine version.
- The existing bounded daily-header age monitor is reused. Fresh and warning are allowed (warning starts at two days); expired (>7 days), malformed and any future daily epoch are rejected. Main and bytecode are intentionally not subject to daily's seven-day policy: valid releases may be much older. Age alone is never cryptographic verification. The ClamAV cert store is part of the installed trusted toolchain, not provided by the DB candidate.
- Per-file limits: 256 MiB per CVD, 1 MiB per detached signature; copying uses at most 1 MiB chunks, no hardlink/reflink to mutable candidates. Source size/mtime/ctime must remain stable during copying. Inventory space before preparation, retain old snapshots, and reserve normal host/database headroom. No automated retention/deletion or global disk reservation is supplied.

## Offline commands (manual, not executed against live state)

Create an updater-owned store on an approved filesystem outside `/var/lib/clamav`, staging storage and application secrets. Store directories need traversable permissions if the eventual deployment accesses them directly; bind mounts may mount the selected snapshot root. Use a private scratch directory and restrictive umask for the operator environment.

```sh
umask 022
# STORE and CANDIDATE are explicitly reviewed absolute paths; store already exists.
python3 deploy/native-scanner/signature_update.py prepare "$STORE" "$CANDIDATE"
# Successful JSON: state=prepared, snapshot=<32 lowercase hex>, versions, daily_age.
# Preparation NEVER changes current.
python3 deploy/native-scanner/signature_update.py promote "$STORE" "$REVIEWED_SNAPSHOT_ID"
# Successful JSON includes previous=<old ID or null>, for the operator change record.
```

Exit 0 is successful preparation/on-disk selection; 1 is rejection; 2 with `promotion_indeterminate` is an unsuccessful durability/rollback attempt requiring operator reconciliation. argparse usage errors also use exit 2, with usage text. Native errors and input paths are not copied into diagnostic JSON.

Both operations take the same nonblocking exclusive `flock` on a persistent `.update.lock`. Never delete/recreate that lock inode while updates may run. Concurrent processes fail instead of racing. Every preparation gets a private `.preparing-*` directory under `snapshots/` on the store filesystem. Completed files are fsynced, mode 0444; snapshot directory mode 0555 is fsynced and atomically renamed to a random ID, then its parent is fsynced. Root/snapshot filesystem equality is enforced. Failed preparation removes only its own unfinished directory. A SIGKILL can leave an unreferenced staging directory; it is never interpreted as a selected snapshot.

`current` is a small **regular text file containing one ID**, not a symlink or a database directory. Promotion first re-verifies all six immutable artifacts and age, writes/fsyncs a temporary pointer and backup, then replaces that one pointer atomically and fsyncs the store. No individual DB is ever promoted in place. Downgrading any DB version is rejected unless explicitly requested as rollback. Existing snapshots are never deleted or modified by promotion.

A caught post-replace fsync error attempts atomic restoration of the previous pointer (or removes the first pointer), followed by fsync. Permanent I/O failure may also prevent rollback: exit 2 is deliberately **not** a claim that the pointer stayed old. All last-valid snapshot files remain retained, and no running bind mount is changed. SIGKILL before the commit leaves the old pointer; SIGKILL after commit can expose the complete new snapshot, not a mixed DB set. Actual power loss/disk firmware/filesystem failure is not proved by process-kill tests: after uncertain durability inspect the pointer and all retained snapshots under the update lock before any deployment. Do not automate a service restart from ambiguous output.

## Deployable manual handoff to existing packaging

**No service activation commands were executed.** After separate owner approval:

1. Save the exact ID, versions, daily-age summary and old deployment's exact snapshot path in the change record. Keep intake paused/disabled. An on-disk selected snapshot is still a *candidate for engine acceptance*.
2. Set **one identical concrete path** `SCANNER_SIGNATURE_DIR="$STORE/snapshots/$REVIEWED_SNAPSHOT_ID"`. Use the ID returned/reviewed from the command, not an unchecked filename or a dynamic `/current` path. Do not mount the store root, pointer, `.preparing-*`, a symlink, or mutable download directory.
3. Existing `deploy/native-scanner/compose.yaml` consumes that path as a read-only daemon mount. Existing `deploy/compose.native-intake.yaml` consumes that **same** variable for **both** `native_scanner` and `validator` (the clamdscan/freshness client). Render the relevant Compose configuration, review both exact source paths, UID/modes and image/tool/certificate pins. This is a manual handoff to the existing packaging, not a new live updater integration.
4. In the separately approved isolated deployment, recreate daemon and validator together against that path; do not replace only client headers or rely on a symlink flip/clamd self-check reload. Wait for readiness; run harmless PDF/PNG plus standard harmless EICAR and outage/expiry checks through the actual worker boundary. Only then approve routing. Startup/readiness compatibility may fail despite valid signatures; keep the old reviewed deployment and snapshots available. A pointer switch alone does not change existing bind mounts or the loaded engine.
5. If acceptance or recreation fails, leave intake closed, select a previous independently verified **still-fresh** snapshot with the explicit rollback command below, and coordinate both mounts/recreation/readiness again. Never restore only a fresh header over an old engine. Never roll back to expired data or bypass scanning to regain availability.

```sh
python3 deploy/native-scanner/signature_update.py promote "$STORE" "$PREVIOUS_ID" --rollback
```

Rollback re-runs the same cryptographic, archive, immutable-file and daily-age checks; the flag only permits older versions. Scheduling/fetch approvals, coordinated production deployment, alerts, known-good acceptance records, operator recovery, artifact release review and safe snapshot retention remain open.

## Sanitized execution evidence (2026-11-27)

Before copies: repository filesystem had 23 GiB available, host memory 3.7 GiB total / 1.9 GiB available; no heavy database copies or daemon load were needed. Existing public DB sizes were daily 23,446,329 bytes, main 89,072,577 bytes, bytecode 281,702 bytes. Installed tool help reported 1.5.4 and explicit detached verification/certificate support.

Behavioral REDs observed before corresponding implementations/fixes:

- Missing CLI: incomplete-candidate test expected rejection exit 1, actual 2 because the command did not exist.
- Injected post-pointer fsync failure: current incorrectly changed to new ID rather than preserving previous; added atomic rollback.
- Downgrade: expected ValueError, none raised; added explicit rollback gate.
- Cross-filesystem snapshot store: expected ValueError, none raised; added same-filesystem check.

Additional defensive tests exercise actual temporary files and child processes. Synthetic orchestration tests deliberately stub native verification; they **are not cryptographic success evidence**. They cover the required DB/signature omissions, invalid/future/expired age, immutable separate preparation/promotion, re-verification rejection, unsafe leaf types/permissions, injected rename/fsync failures, independent-process lock contention and real SIGKILL before and after pointer commit. Verifier command/timeout tests stub subprocess failure, not a valid signature. Fixture setup initially hit directory/umask safety rejection; those setup errors are not counted as behavioral REDs.

```sh
umask 022
TMPDIR=/home/ubuntu/.hermes/cache/scratch PYTHONDONTWRITEBYTECODE=1 \
  python3 -m unittest discover -s deploy/native-scanner -p 'test_signature*.py' -v
python3 deploy/native-scanner/verify-signatures-local.py
```

Final combined Python result: **31 tests passed** (15 updater/orchestration tests plus the unchanged 16 monitor tests). No failures or skips.

The real installed sigtool smoke runs **without mocked sigtool** in a disposable `--network=none`, read-only, UID 1000, capability-free, no-new-privileges container: selected installed binary/ldd-library mounts, public signatures and trusted certs only; empty allowlisted environment; 512 MiB RAM/no swap, 0.5 CPU, 32 PIDs, 1 MiB file-size limit, 16 MiB noexec private scratch, 240-second outer deadline and explicit cleanup/readback. No source, app credentials, DB, host Docker socket or app storage is mounted. No image pulls/installs occur. Normal execution reads daily/main/bytecode in place. Only the tiny bytecode DB is copied in container scratch for a corruption negative control; large DBs are not copied.

Actual smoke JSON reported installed version `ClamAV 1.5.4/28194/Wed Nov 25 06:26:59 2026`, all three detached+payload checks passed, tampered payload rejected by both checks, missing trusted certificates rejected, and exit 0. Disposable container removal was read back. This proves these installed artifacts/tools, not fresh network download, full real-snapshot preparation/promotion, daemon reload or current engine readiness.

Fresh application regression: `npm run typecheck`, `npm run lint`, `npm run build -- --outDir /home/ubuntu/.hermes/cache/scratch/paperoffice-signature-update-dist` all exit 0; `npm test -- --cache=false --fileParallelism=false`: **24 files / 184 tests passed**. Commands used an empty environment with the installed Node/npm directories explicitly allowlisted in PATH, scratch HOME/TMPDIR. An initial PATH containing only standard system bins could not find npm (exit 127); corrected using discovered installed tool paths, no dependency installs. Known unrelated retired transport fixture `TypeError: pool.query is not a function` remains in stderr; output is not pristine. No integration/e2e/pilot DB or full native-daemon matrix rerun is claimed for this tooling-only slice.

## Remaining gates

No OpenCode, approval bypass, paid calls, Google writes, service restarts/timers, live host signature updates, memory-floor reductions, commit or push. No live attachment or external fetch authorization follows from these results. P2.6/P6.4/P6.8 remain open. Durable **€5 pre-paid OCR/AI financial reservations and reconciliation**, billing linkage, fresh release/deployment acceptance, scheduling and external alert destinations remain explicit separate gates. Storage or snapshot selection is not a financial reservation and cryptographic validity is not an attachment-processing launch decision.
