#!/usr/bin/env python3
"""Bounded no-network smoke of installed sigtool against public installed DBs, no copies."""
import json
from pathlib import Path
import re
import subprocess
import uuid


def main():
    binary = Path('/usr/bin/sigtool')
    libraries = subprocess.check_output(['ldd', str(binary)], text=True)
    paths = set(re.findall(r'(/[^\s()]+)', libraries))
    name = 'paperoffice-signature-smoke-' + uuid.uuid4().hex
    command = ['sudo', '-n', 'docker', 'run', '--name=' + name, '--rm', '--pull=never', '--network=none',
               '--read-only', '--user=1000:1000', '--cap-drop=ALL',
               '--security-opt=no-new-privileges', '--memory=512m', '--memory-swap=512m',
               '--cpus=0.5', '--pids-limit=32', '--ulimit', 'fsize=1048576:1048576',
               '--tmpfs', '/scratch:rw,noexec,nosuid,size=16m,uid=1000,gid=1000,mode=700',
               '--workdir=/scratch', '--entrypoint=/usr/bin/env',
               '--mount', 'type=bind,src=/var/lib/clamav,dst=/signatures,readonly',
               '--mount', 'type=bind,src=/etc/clamav/certs,dst=/etc/clamav/certs,readonly',
               '--mount', f'type=bind,src={binary},dst={binary},readonly']
    for path in sorted(paths):
        command.extend(['--mount', f'type=bind,src={Path(path).resolve()},dst={path},readonly'])
    command.extend(['node:26.13.1-bookworm-slim', '-i', 'PATH=/usr/bin:/bin',
                    'HOME=/scratch', 'TMPDIR=/scratch', 'CVD_CERTS_DIR=/etc/clamav/certs',
                    '/bin/sh', '-c', '''set -eu
for name in daily main bytecode; do
  /usr/bin/sigtool --verify /signatures/$name.cvd >/dev/null 2>&1
  /usr/bin/sigtool --info /signatures/$name.cvd >/dev/null 2>&1
done
# Only the tiny bytecode DB is copied for the corruption negative control.
cp /signatures/bytecode.cvd /scratch/bytecode.cvd
cp /signatures/bytecode-*.cvd.sign /scratch/
printf 'TAMPERED' | dd of=/scratch/bytecode.cvd bs=1 seek=512 conv=notrunc 2>/dev/null
if /usr/bin/sigtool --verify /scratch/bytecode.cvd >/dev/null 2>&1; then exit 10; fi
if /usr/bin/sigtool --info /scratch/bytecode.cvd >/dev/null 2>&1; then exit 11; fi
mkdir /scratch/empty-certs
if CVD_CERTS_DIR=/scratch/empty-certs /usr/bin/sigtool --verify /signatures/bytecode.cvd >/dev/null 2>&1; then exit 12; fi
'''])
    try:
        result = subprocess.run(command, timeout=240, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    finally:
        subprocess.run(['sudo', '-n', 'docker', 'rm', '-f', name], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=15)
    remaining = subprocess.check_output(['sudo', '-n', 'docker', 'ps', '-a', '--filter',
                                         'name=^/' + name + '$', '--format', '{{.Names}}'], text=True, timeout=15)
    if remaining.strip():
        raise RuntimeError('disposable smoke cleanup failed')
    installed_version = subprocess.check_output([str(binary), '--version'], text=True).strip()
    print(json.dumps({'installed_sigtool': installed_version, 'databases_checked': ['daily', 'main', 'bytecode'],
                      'detached_and_payload_checks': 'passed' if result.returncode == 0 else 'failed',
                      'negative_controls': 'tampered_payload_and_missing_certificates',
                      'network': 'none', 'database_copies': 'bytecode_only_for_negative_control', 'exit_code': result.returncode}))
    return result.returncode


if __name__ == '__main__':
    raise SystemExit(main())
