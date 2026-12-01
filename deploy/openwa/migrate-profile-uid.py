#!/usr/bin/env python3
"""Copy-only UID-20002 profile migration for sandboxed OpenWA.

Never mutates the source profile directory. Defaults to --dry-run.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def scan_source(source: Path, max_bytes: int) -> list[tuple[Path, str, int, str]]:
    if not source.is_dir() or source.is_symlink():
        raise ValueError('SOURCE_MUST_BE_REAL_DIRECTORY')
    entries: list[tuple[Path, str, int, str]] = []
    total_bytes = 0
    for root, dirs, files in os.walk(source, followlinks=False):
        root_path = Path(root)
        for d in dirs:
            dp = root_path / d
            if dp.is_symlink():
                raise ValueError(f'SYMLINK_FORBIDDEN:{dp}')
        for f in sorted(files):
            fp = root_path / f
            if fp.is_symlink():
                raise ValueError(f'SYMLINK_FORBIDDEN:{fp}')
            if not fp.is_file():
                continue
            size = fp.stat().st_size
            total_bytes += size
            if total_bytes > max_bytes:
                raise ValueError(f'PROFILE_QUOTA_EXCEEDED:{total_bytes}>{max_bytes}')
            rel = fp.relative_to(source).as_posix()
            entries.append((fp, rel, size, sha256_file(fp)))
    entries.sort(key=lambda item: item[1])
    return entries


def migrate_profile(
    source: Path,
    dest: Path,
    *,
    max_bytes: int = 536_870_912,
    uid: int = 20002,
    gid: int = 20002,
    apply: bool = False,
    chown: bool = False,
) -> dict[str, object]:
    entries = scan_source(source, max_bytes)
    total_bytes = sum(item[2] for item in entries)
    if not apply:
        return {
            'mode': 'dry-run',
            'fileCount': len(entries),
            'totalBytes': total_bytes,
            'maxBytes': max_bytes,
            'uid': uid,
            'gid': gid,
            'verified': False,
        }

    if dest.exists():
        if dest.is_symlink() or not dest.is_dir():
            raise ValueError('DEST_MUST_BE_DIRECTORY')
        if any(dest.iterdir()):
            raise ValueError('DEST_NOT_EMPTY')
    else:
        dest.mkdir(parents=True, mode=0o700)
    os.chmod(dest, 0o700)
    if chown:
        os.chown(dest, uid, gid)

    manifest_lines: list[str] = []
    for src_file, rel, _size, expected_hash in entries:
        dst_file = dest / rel
        dst_parent = dst_file.parent
        if not dst_parent.exists():
            dst_parent.mkdir(parents=True, mode=0o700)
            os.chmod(dst_parent, 0o700)
            if chown:
                os.chown(dst_parent, uid, gid)
        shutil.copyfile(src_file, dst_file)
        os.chmod(dst_file, 0o600)
        if chown:
            os.chown(dst_file, uid, gid)
        actual_hash = sha256_file(dst_file)
        if actual_hash != expected_hash:
            raise RuntimeError(f'HASH_MISMATCH:{rel}')
        manifest_lines.append(f'{actual_hash}  {rel}')

    manifest_path = dest / 'manifest.sha256'
    manifest_path.write_text('\n'.join(manifest_lines) + ('\n' if manifest_lines else ''), encoding='utf-8')
    os.chmod(manifest_path, 0o600)
    if chown:
        os.chown(manifest_path, uid, gid)

    return {
        'mode': 'apply',
        'fileCount': len(entries),
        'totalBytes': total_bytes,
        'maxBytes': max_bytes,
        'uid': uid,
        'gid': gid,
        'chown': chown,
        'verified': True,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--dest', required=True, type=Path)
    parser.add_argument('--max-bytes', type=int, default=536_870_912)
    parser.add_argument('--uid', type=int, default=20002)
    parser.add_argument('--gid', type=int, default=20002)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--chown', action='store_true')
    args = parser.parse_args()
    result = migrate_profile(
        args.source,
        args.dest,
        max_bytes=args.max_bytes,
        uid=args.uid,
        gid=args.gid,
        apply=args.apply,
        chown=args.chown,
    )
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
