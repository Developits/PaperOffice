#!/usr/bin/env python3
"""Local scheduled age observation of an operator-attested deployed snapshot. No reload."""
import argparse
import json
import os
from pathlib import Path
import tempfile
import time

from signature_monitor import classify_signature, EXIT_CODES
from signature_update import regular, safe_directory, update_lock

DEFAULT_STATE = Path('/home/ubuntu/.local/state/paperoffice-signatures')
DEFAULT_DEPLOYMENT = Path('/home/ubuntu/.config/paperoffice-pilot/scanner-deployment.json')


def read_json(path):
    with regular(path, 8192) as stream:
        return json.load(stream)


def stored_status(root, deployment, *, now=None):
    """Fail closed on missed runs, changed deployment or unsafe local output."""
    now = time.time() if now is None else now
    try:
        safe_directory(root, owned=True)
        result = read_json(root / 'status.json')
        config = read_json(deployment)
        if result['deployment'] != config or not 0 <= now - result['checked_at'] <= 900:
            raise ValueError('stale')
        if result['state'] not in EXIT_CODES:
            raise ValueError('invalid state')
        return result
    except (OSError, ValueError, KeyError, TypeError):
        return {'state': 'invalid', 'reason': 'STALE_OR_UNREADABLE_STATUS'}


def observe(deployment):
    if not deployment.exists():
        return {'state': 'invalid', 'reason': 'NOT_CONFIGURED'}, None
    config = read_json(deployment)
    if set(config) != {'daemon_snapshot', 'client_snapshot', 'accepted_deployment'}:
        raise ValueError('invalid deployment')
    # Attestation is written only after coordinated recreation/acceptance; never use store/current.
    if (config['accepted_deployment'] is not True
            or config['daemon_snapshot'] != config['client_snapshot']):
        raise ValueError('deployment mismatch')
    snapshot = Path(config['daemon_snapshot'])
    if not snapshot.is_absolute():
        raise ValueError('absolute snapshot required')
    safe_directory(snapshot)
    if snapshot.stat().st_mode & 0o222:
        raise ValueError('mutable snapshot')
    header = snapshot / 'daily.cld'
    if not header.exists() and not header.is_symlink():
        header = snapshot / 'daily.cvd'
    if header.lstat().st_mode & 0o222:
        raise ValueError('mutable header')
    return classify_signature(header), config


def run(root, deployment):
    os.umask(0o077)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    safe_directory(root, owned=True)
    if root.stat().st_mode & 0o077:
        raise ValueError('private state required')
    with update_lock(root):
        try:
            previous = read_json(root / 'status.json')['state']
        except (OSError, ValueError, KeyError, TypeError):
            previous = None
        try:
            result, config = observe(deployment)
        except (OSError, ValueError, KeyError, TypeError):
            result, config = {'state': 'invalid', 'reason': 'INVALID_DEPLOYMENT'}, None
        result = {**result, 'checked_at': int(time.time()), 'deployment': config,
                  'previous_state': previous, 'transition': previous != result['state']}
        fd, name = tempfile.mkstemp(prefix='.status-', dir=root)
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump(result, stream, sort_keys=True)
                stream.write('\n')
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, root / 'status.json')
        finally:
            Path(name).unlink(missing_ok=True)
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-dir', type=Path, default=DEFAULT_STATE)
    parser.add_argument('--deployment', type=Path, default=DEFAULT_DEPLOYMENT)
    args = parser.parse_args()
    try:
        result = run(args.state_dir, args.deployment)
    except (OSError, ValueError):
        result = {'state': 'invalid', 'reason': 'LOCAL_IO_OR_LOCK_FAILURE'}
    # Journal never receives configured paths, headers, exception strings or environment.
    print(json.dumps({key: value for key, value in result.items() if key != 'deployment'}, sort_keys=True))
    return EXIT_CODES[result['state']]


if __name__ == '__main__':
    raise SystemExit(main())
