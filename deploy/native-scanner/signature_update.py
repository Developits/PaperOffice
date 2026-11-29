#!/usr/bin/env python3
"""Offline CVD snapshot preparation and controlled pointer promotion (no live reload)."""
import argparse
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import uuid

from signature_monitor import classify_signature, read_signature_header

DATABASES = ('daily', 'main', 'bytecode')
MAX_DATABASE_BYTES = 256 * 1024 * 1024
ID = re.compile(r'[0-9a-f]{32}')


def safe_directory(path, *, owned=False):
    path = Path(os.path.abspath(path))
    private = False
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if (not stat.S_ISDIR(info.st_mode)
                or (info.st_mode & 0o022 and not private)
                or (owned and info.st_uid not in (0, os.geteuid()))):
            raise ValueError('unsafe directory')
        private = private or (info.st_uid == os.geteuid() and not info.st_mode & 0o077)
    if owned and path.stat().st_uid != os.geteuid():
        raise ValueError('store must be owned by updater')
    return path


def regular(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or info.st_size <= 0 or info.st_size > limit or info.st_mode & 0o022):
        os.close(fd)
        raise ValueError('unsafe file')
    return os.fdopen(fd, 'rb')


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextlib.contextmanager
def update_lock(root):
    root = safe_directory(root, owned=True)
    fd = os.open(root / '.update.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or info.st_uid != os.geteuid() or info.st_mode & 0o077):
            raise ValueError('unsafe lock')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield root
    finally:
        os.close(fd)


def copy_file(source, target, limit):
    with regular(source, limit) as inp, open(target, 'xb') as out:
        before = os.fstat(inp.fileno())
        remaining = limit
        while chunk := inp.read(min(1024 * 1024, remaining + 1)):
            remaining -= len(chunk)
            if remaining < 0:
                raise ValueError('file grew beyond bound')
            out.write(chunk)
        after = os.fstat(inp.fileno())
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
                after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('source changed')
        out.flush()
        os.fchmod(out.fileno(), 0o444)
        os.fsync(out.fileno())


def version(path):
    fields = read_signature_header(path).decode('ascii').strip().split(':')
    value = fields[2]
    if not re.fullmatch(r'[0-9]{1,12}', value):
        raise ValueError('invalid version')
    return int(value)


def verify_database(path):
    # Both are necessary: detached authenticity AND CVD payload integrity. Never --info alone.
    for command in (['/usr/bin/sigtool', '--verify', str(path)],
                    ['/usr/bin/sigtool', '--info', str(path)]):
        result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=120,
                                env={'PATH': '/usr/bin:/bin', 'CVD_CERTS_DIR': '/etc/clamav/certs'})
        if result.returncode:
            raise ValueError('cryptographic verification failed')


def inspect_snapshot(path):
    safe_directory(path)
    expected = set()
    versions = {}
    for name in DATABASES:
        db = path / (name + '.cvd')
        with regular(db, MAX_DATABASE_BYTES):
            pass
        number = version(db)
        sign = f'{name}-{number}.cvd.sign'
        with regular(path / sign, 1024 * 1024):
            pass
        expected.update((db.name, sign))
        verify_database(db)
        versions[name] = number
    if set(os.listdir(path)) != expected:
        raise ValueError('unexpected snapshot files')
    health = classify_signature(path / 'daily.cvd')
    if health['state'] not in ('fresh', 'warning'):
        raise ValueError('daily database invalid or expired')
    return {'versions': versions, 'daily_age': health}


def prepare(root, source):
    source = safe_directory(source)
    with update_lock(root) as root:
        snapshots = root / 'snapshots'
        snapshots.mkdir(mode=0o755, exist_ok=True)
        safe_directory(snapshots, owned=True)
        if snapshots.stat().st_dev != root.stat().st_dev:
            raise ValueError('snapshots must share store filesystem')
        staging = Path(tempfile.mkdtemp(prefix='.preparing-', dir=snapshots))
        try:
            for name in DATABASES:
                db = name + '.cvd'
                copy_file(source / db, staging / db, MAX_DATABASE_BYTES)
                sign = f'{name}-{version(staging / db)}.cvd.sign'
                copy_file(source / sign, staging / sign, 1024 * 1024)
            summary = inspect_snapshot(staging)
            os.chmod(staging, 0o555)
            sync_directory(staging)
            identity = uuid.uuid4().hex
            os.rename(staging, snapshots / identity)
            sync_directory(snapshots)
            return {'state': 'prepared', 'snapshot': identity, **summary}
        finally:
            if staging.exists():
                os.chmod(staging, 0o700)
                shutil.rmtree(staging)


def current_id(root):
    if not (root / 'current').exists() and not (root / 'current').is_symlink():
        return None
    with regular(root / 'current', 64) as stream:
        value = stream.read().decode('ascii').strip()
    if not ID.fullmatch(value):
        raise ValueError('invalid current pointer')
    return value


def promote(root, identity, *, rollback=False):
    if not ID.fullmatch(identity):
        raise ValueError('invalid snapshot identifier')
    with update_lock(root) as root:
        target = root / 'snapshots' / identity
        safe_directory(root / 'snapshots', owned=True)
        safe_directory(target, owned=True)
        if target.stat().st_dev != root.stat().st_dev:
            raise ValueError('snapshots must share store filesystem')
        summary = inspect_snapshot(target)
        # Snapshots are operationally immutable, not protected against their trusted owner/root.
        if target.stat().st_mode & 0o222 or any(p.lstat().st_mode & 0o222 for p in target.iterdir()):
            raise ValueError('snapshot is writable')
        previous = current_id(root)
        if previous and not rollback:
            prior = root / 'snapshots' / previous
            safe_directory(prior, owned=True)
            if any(summary['versions'][name] < version(prior / (name + '.cvd')) for name in DATABASES):
                raise ValueError('downgrade requires explicit rollback')
        temporary = root / ('.pointer-' + uuid.uuid4().hex)
        backup = root / ('.rollback-' + uuid.uuid4().hex)
        replaced = False
        try:
            if previous:
                copy_file(root / 'current', backup, 64)
            with open(temporary, 'xb') as out:
                out.write((identity + '\n').encode('ascii'))
                out.flush()
                os.fchmod(out.fileno(), 0o444)
                os.fsync(out.fileno())
            # This is the sole commit point; no DB files are replaced individually.
            os.replace(temporary, root / 'current')
            replaced = True
            sync_directory(root)
        except OSError:
            if replaced:
                try:
                    if previous:
                        os.replace(backup, root / 'current')
                    else:
                        (root / 'current').unlink()
                    sync_directory(root)
                except OSError as error:
                    raise RuntimeError('pointer durability indeterminate; snapshots retained') from error
            raise
        finally:
            with contextlib.suppress(OSError):
                temporary.unlink(missing_ok=True)
            with contextlib.suppress(OSError):
                backup.unlink(missing_ok=True)
        return {'state': 'promoted', 'snapshot': identity, 'previous': previous, **summary}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for name, argument in (('prepare', 'source'), ('promote', 'snapshot')):
        command = commands.add_parser(name)
        command.add_argument('store', help='Existing trusted owner-writable directory, never /var/lib/clamav')
        command.add_argument(argument)
        if name == 'promote':
            command.add_argument('--rollback', action='store_true', help='Explicitly allow an older still-valid snapshot')
    args = parser.parse_args()
    try:
        result = prepare(args.store, args.source) if args.command == 'prepare' else promote(
            args.store, args.snapshot, rollback=args.rollback)
    except RuntimeError:
        print(json.dumps({'state': 'promotion_indeterminate', 'reason': 'pointer_durability_failure_snapshots_retained'}))
        return 2
    except (OSError, ValueError, subprocess.SubprocessError, UnicodeError, IndexError):
        print(json.dumps({'state': 'candidate_rejected', 'reason': 'verification_or_filesystem_failure'}))
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
