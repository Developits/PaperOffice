#!/usr/bin/env python3
"""Disposable OFFLINE image verification. No session, account or live mounts."""
import pathlib
import subprocess
import uuid

root = pathlib.Path(__file__).resolve().parents[2]
image = 'paperoffice-openwa:5.14.1-sandboxed-offline'
seccomp = root / 'deploy/openwa/seccomp-paperoffice-openwa.json'
name = 'po-openwa-offline-' + uuid.uuid4().hex[:12]
base = ['sudo', '-n', 'docker']
cmd = base + ['run', '--rm', '--name', name, '--network', 'none', '--read-only',
 '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
 '--security-opt', 'apparmor=paperoffice-openwa',
 '--security-opt', f'seccomp={seccomp}',
 '--memory', '768m', '--shm-size', '64m',
 '--cpus', '1', '--pids-limit', '256', '--ulimit', 'fsize=134217728:134217728',
 '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=32m,uid=20002,gid=20002,mode=0700',
 '--tmpfs', '/data:rw,noexec,nosuid,nodev,size=128m,uid=20002,gid=20002,mode=0700',
 '-v', f'{root / "deploy/openwa"}:/opt/openwa/checks:ro',
 '--entrypoint', '/usr/bin/env', image, '-i', 'PATH=/usr/local/bin:/usr/bin:/bin',
 'HOME=/data', 'TMPDIR=/tmp', 'OPENWA_SESSION_ID=synthetic', 'OPENWA_API_KEY=synthetic',
 'OPENWA_PLUGIN_SECRET=synthetic', '/bin/sh', '-c',
 'node --test /opt/openwa/checks/isolation-contract.test.mjs && node /opt/openwa/checks/containment-check.mjs']
try:
    subprocess.run(cmd, check=True, timeout=60)
finally:
    subprocess.run(base + ['rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
