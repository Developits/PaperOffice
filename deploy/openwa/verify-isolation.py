#!/usr/bin/env python3
"""Disposable OFFLINE image verification. No session, account or live mounts."""
import pathlib
import subprocess
import uuid

root = pathlib.Path(__file__).resolve().parents[2]
image = 'sha256:c893f306aca81a28e12a69eeff2ea88f1eba0e16d047decf455baf353d9908a3'
name = 'po-openwa-offline-' + uuid.uuid4().hex[:12]
base = ['sudo', '-n', 'docker']
cmd = base + ['run', '--rm', '--name', name, '--network', 'none', '--read-only',
 '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '512m',
 '--cpus', '1', '--pids-limit', '64', '--ulimit', 'fsize=134217728:134217728',
 '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=32m,uid=20002,gid=20002,mode=0700',
 '--tmpfs', '/data:rw,noexec,nosuid,nodev,size=128m,uid=20002,gid=20002,mode=0700',
 '-v', f'{root / "deploy/openwa"}:/opt/openwa/checks:ro',
 '--entrypoint', '/usr/bin/env', image, '-i', 'PATH=/usr/local/bin:/usr/bin:/bin',
 'HOME=/data', 'TMPDIR=/tmp', 'OPENWA_SESSION_ID=synthetic', 'OPENWA_API_KEY=synthetic',
 'OPENWA_PLUGIN_SECRET=synthetic', '/bin/sh', '-c',
 'node --test /opt/openwa/checks/isolation-contract.test.mjs && node /opt/openwa/checks/containment-check.mjs']
try:
    subprocess.run(cmd, check=True, timeout=40)
finally:
    subprocess.run(base + ['rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
