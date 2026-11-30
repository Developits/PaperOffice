# Local signature-age monitor — verified scope

This is a read-only operator command, not an updater, alert delivery service, AV readiness check, or attachment authorization. It uses the existing Python standard-library deployment tooling pattern and existing synthetic test scaffold. No dependencies or new framework were added. The production `clamdscan` wrapper, daemon configuration, restricted validator parser, application configuration and signature snapshots were not changed.

## Run

```sh
python3 deploy/native-scanner/signature_monitor.py /path/to/reviewed-snapshot/daily.cld
# Use daily.cvd explicitly if that is the active database instead.
```

Choose the same immutable snapshot mounted into both daemon and client. When both files exist, match the wrapper's `daily.cld` preference; do not select another file to hide an invalid active header. The command never falls back to another header. It emits one JSON object without paths, raw headers, tracebacks or environment values.

| State | Age | Exit |
|---|---|---|
| fresh | 0 through less than 172800 seconds | 0 |
| warning | 172800 through 604800 seconds inclusive | 1 |
| expired | greater than 604800 seconds | 2 |
| invalid | missing, unreadable, malformed, nonregular, symlink or any future timestamp | 3 |

Exactly seven days remains warning to match the wrapper's existing `age > 7 * 86400` hard-expiry comparison. Warning begins at two days, five days before hard expiry. Monitor future-date rejection is deliberately stricter than the unchanged wrapper's one-hour tolerance. Argument usage errors use argparse's exit 2 and usage text, not a header-health JSON response.

The reader performs one nonblocking, no-follow open, checks the descriptor is a regular file, and requests at most 512 bytes once. It checks ASCII, header magic/field layout, numeric version/count/functionality, MD5 format and a positive integer epoch in field index 8. A full 512-byte read ending inside a field is invalid. Neither header syntax nor age authenticates a database signature or proves which database an already-running engine loaded. Only separately approved engine verification and coordinated snapshot deployment can establish those facts.

## Sanitized execution evidence

Synthetic files used temporary directories under `/home/ubuntu/.hermes/cache/scratch`; no installed signatures, services or live database were touched. Tests ran in the owner's selected current development environment, not a newly constructed sandbox.

TDD: the fresh CLI assertion first failed with actual exit 2 because `signature_monitor.py` did not exist. The existing scaffold also initially produced seven missing-module errors; those errors alone are not the behavioral RED claim. Subsequent malformed-metadata tests failed with `fresh != invalid`; a deliberately cut epoch at byte 512 also failed with `fresh != invalid` before its fix. Final result:

```sh
TMPDIR=/home/ubuntu/.hermes/cache/scratch PYTHONDONTWRITEBYTECODE=1 \
  python3 -m unittest discover -s deploy/native-scanner -p test_signature_monitor.py -v
# Ran 16 tests; OK.
```

Coverage: CVD/CLD, four states, exact warning/expiry boundaries, future by one second, missing and malformed input, non-ASCII, numeric and MD5 metadata, truncated epoch, actual CLI exit codes, sanitized output, symlink/directory/FIFO rejection, large input and the single 512-byte read request.

Additional checks ran with an empty environment and explicit tool PATH, scratch HOME/TMPDIR:

- `npm run typecheck`: exit 0.
- `npm run lint`: exit 0.
- `npm run build -- --outDir /home/ubuntu/.hermes/cache/scratch/paperoffice-signature-monitor-dist`: exit 0.
- `npm test -- --cache=false --fileParallelism=false`: 24 files, 184 tests passed. Known unrelated retired transport fixture stderr remains `TypeError: pool.query is not a function`; output is not pristine.
- `git diff --check`: exit 0.

No integration/e2e or native daemon matrix rerun: this isolated read-only CLI does not use PostgreSQL or invoke native parsers. Historical native evidence remains historical. No OpenCode calls, approval bypass, new sandbox, updater/network activation, host service changes, paid API calls, Google writes, live attachment enablement, commit or push. Scanner memory floor was not changed.

## Subsequent offline updater slice

[CONTROLLED_SIGNATURE_UPDATES.md](CONTROLLED_SIGNATURE_UPDATES.md) now supplies offline detached-signature/archive verification, immutable preparation, atomic on-disk selection and explicit rollback with a manual packaging handoff. This supersedes the corresponding coding deferral below, not deployment, fetch, scheduling, alerts or loaded-engine readiness. This read-only monitor and its exits remain unchanged.

## Scheduled local operations follow-on

[SCHEDULED_SIGNATURE_OPERATIONS.md](SCHEDULED_SIGNATURE_OPERATIONS.md) adds an actual oneshot, uninstalled timer/service templates, local status/transitions and optional pilot-health aggregation. No authoritative deployed snapshot exists yet: NOT_CONFIGURED remains explicit. External alert delivery, schedule activation and live deployment remain gated.

## Remaining gates (historical at monitor delivery)

Controlled signature download, cryptographic verification, immutable promotion, coordinated daemon/client restart and rollback still require a separately approved updater workflow. Scheduling, external alert destinations and recovery automation are not installed by this command. Durable **€5 pre-paid OCR/AI financial reservations and reconciliation** remain open; storage quota reservations are not financial reservations. Live messaging-only/developer restrictions and sensitive-intake-disabled settings remain untouched.
