#!/usr/bin/env python3
"""Private pilot backup/restore drill and local status. Never prints payloads/secrets."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
import urllib.request
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

DB = 'paperoffice-pilot-postgres'
SERVICES = [DB, 'paperoffice-pilot-api', 'paperoffice-pilot-worker',
            'paperoffice-pilot-scheduler', 'paperoffice-openwa-pilot']
ROOT = Path('/home/ubuntu/.local/state/paperoffice-pilot-ops')
KEY = ROOT / 'backup.key'
MAGIC = b'POBACKUP1'


def docker(*args, data=None, timeout=180):
    return subprocess.run(['sudo', '-n', 'docker', *args], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          check=True, timeout=timeout).stdout


def private_dir(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.is_symlink() or path.stat().st_mode & 0o077:
        raise RuntimeError('private directory permissions required')


def key():
    if not KEY.exists():
        fd = os.open(KEY, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as f:
            f.write(secrets.token_bytes(32))
    if KEY.is_symlink() or KEY.stat().st_mode & 0o077:
        raise RuntimeError('private key permissions required')
    return KEY.read_bytes()


def save(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())


def prune_local_backups(retention_days=14, min_keep=2):
    cutoff = time.time() - retention_days * 86400
    backups = sorted(ROOT.glob('db-*.aesgcm'), key=lambda p: p.stat().st_mtime, reverse=True)
    pruned = []
    for old in backups[max(1, min_keep):]:
        if old.stat().st_mtime < cutoff:
            old.unlink()
            pruned.append(old.name)
    return pruned


def backup(prune_days=14):
    # Credentials expand only inside the existing DB container, never into host args.
    dump = docker('exec', DB, 'sh', '-c',
                  'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-acl')
    if not dump.startswith(b'PGDMP'):
        raise RuntimeError('invalid dump')
    nonce = secrets.token_bytes(12)
    encrypted = MAGIC + nonce + AESGCM(key()).encrypt(nonce, dump, MAGIC)
    path = ROOT / ('db-' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
                   + '-' + secrets.token_hex(3) + '.aesgcm')
    save(path, encrypted)
    pruned = prune_local_backups(prune_days) if prune_days > 0 else []
    return {'backup': str(path), 'encrypted_bytes': len(encrypted), 'pruned_count': len(pruned)}


def restore_verify(path):
    blob = path.read_bytes()
    if not blob.startswith(MAGIC):
        raise RuntimeError('unsupported backup')
    start = len(MAGIC)
    dump = AESGCM(key()).decrypt(blob[start:start+12], blob[start+12:], MAGIC)
    image = docker('inspect', DB, '--format', '{{.Image}}').decode().strip()
    name = 'paperoffice-restore-drill-' + secrets.token_hex(6)
    try:
        docker('run', '-d', '--name', name, '--network', 'none', '--restart', 'no',
               '--memory', '384m', '--cpus', '0.5', '--pids-limit', '128',
               '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=512m',
               '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image)
        for _ in range(60):
            try:
                docker('exec', name, 'pg_isready', '-U', 'postgres', timeout=5)
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        else:
            raise RuntimeError('disposable database not ready')
        docker('exec', name, 'createdb', '-U', 'postgres', 'verify')
        docker('exec', '-i', name, 'pg_restore', '-U', 'postgres', '-d', 'verify',
               '--exit-on-error', '--no-owner', '--no-acl', data=dump)
        # Read every public table, checking the restored data is queryable.
        sql = """SELECT format('SELECT count(*) FROM %I.%I;', schemaname, tablename)
                 FROM pg_tables WHERE schemaname='public' ORDER BY tablename;"""
        queries = docker('exec', name, 'psql', '-U', 'postgres', '-d', 'verify',
                         '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql)
        counts = docker('exec', '-i', name, 'psql', '-U', 'postgres', '-d', 'verify',
                        '-At', '-v', 'ON_ERROR_STOP=1', data=queries).decode().splitlines()
        if not counts:
            raise RuntimeError('no public tables restored')
        return {'restore_verified': True, 'public_tables_read': len(counts),
                'total_rows_read': sum(int(n) for n in counts), 'network': 'none'}
    finally:
        docker('rm', '-f', '-v', name)


def health(max_age):
    checks = {}
    for name in SERVICES:
        try:
            status = json.loads(docker('inspect', name, '--format', '{{json .State}}'))
            checks[name] = status['Running'] and status.get('Health', {}).get('Status', 'healthy') == 'healthy'
        except Exception:
            checks[name] = False
    try:
        with urllib.request.urlopen('http://127.0.0.1:3000/healthz', timeout=5) as r:
            body = json.load(r)
            checks['api_healthz'] = r.status == 200 and body.get('ok') is True
    except Exception:
        checks['api_healthz'] = False
    backups = list(ROOT.glob('db-*.aesgcm'))
    checks['recent_encrypted_backup'] = bool(backups) and time.time() - max(p.stat().st_mtime for p in backups) < max_age * 3600
    import sys
    sys.path.insert(0, str(Path(__file__).parent / 'native-scanner'))
    from signature_ops import DEFAULT_DEPLOYMENT, DEFAULT_STATE, stored_status
    scanner = {'enabled': False, 'state': 'invalid', 'reason': 'NOT_CONFIGURED'}
    if DEFAULT_DEPLOYMENT.exists() or DEFAULT_DEPLOYMENT.is_symlink():
        scanner = {**stored_status(DEFAULT_STATE, DEFAULT_DEPLOYMENT), 'enabled': True}
        scanner.pop('deployment', None)
        checks['scanner_signatures'] = scanner['state'] == 'fresh'
    result = {'utc': dt.datetime.now(dt.timezone.utc).isoformat(),
              'ok': all(checks.values()), 'checks': checks, 'scanner': scanner}
    # Atomic local observable state. No webhook payloads, QR, credentials or phone IDs.
    temp = ROOT / ('status-' + secrets.token_hex(6) + '.tmp')
    save(temp, (json.dumps(result) + '\n').encode())
    os.replace(temp, ROOT / 'status.json')
    return result


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['backup', 'restore-verify', 'health'])
    parser.add_argument('path', nargs='?', type=Path)
    parser.add_argument('--max-backup-age-hours', type=float, default=26)
    args = parser.parse_args()
    private_dir(ROOT)
    if args.action == 'backup':
        result = backup()
    elif args.action == 'restore-verify':
        if args.path is None:
            parser.error('restore-verify requires an encrypted backup path')
        result = restore_verify(args.path)
    else:
        result = health(args.max_backup_age_hours)
    print(json.dumps(result, sort_keys=True))
    return 1 if result.get('ok') is False else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        # External error text may contain connection strings; report class only.
        print(json.dumps({'ok': False, 'error_type': type(exc).__name__}), file=sys.stderr)
        sys.exit(2)
