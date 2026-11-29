#!/usr/bin/env python3
"""Offline combined checks with synthetic disposable PostgreSQL, never pilot data."""
import argparse, os, pathlib, subprocess, tempfile, time, uuid
parser = argparse.ArgumentParser()
parser.add_argument('--command', default='npm run typecheck && npm run lint && npm run build -- --outDir /scratch/dist && npm test -- --cache=false && npm run test:integration -- --configLoader native --cache=false && npm run test:e2e -- --configLoader native --cache=false')
opts = parser.parse_args()
ROOT = pathlib.Path(__file__).resolve().parents[2]
D = ['sudo', '-n', 'docker']
name = 'po-scanner-checks-' + uuid.uuid4().hex[:10]
with tempfile.TemporaryDirectory(prefix=name, dir=os.environ.get('TMPDIR', '/home/ubuntu/.hermes/cache/scratch')) as tmp:
    root = pathlib.Path(tmp); root.chmod(0o755)
    env = root / 'synthetic.env'
    env.write_text('DATABASE_URL=postgresql://synthetic:synthetic-only@127.0.0.1:5432/synthetic\nPROVIDER_MODE=mock\nDIRECT_SENSITIVE_MEDIA_ENABLED=false\n')
    env.chmod(0o644)
    limits = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '96', '--cpus', '1', '--ulimit', 'fsize=134217728:134217728']
    try:
        subprocess.run(D + ['run', '-d', '--name', name, '--network', 'none', *limits, '--user', '70:70', '--memory', '256m', '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,size=128m,uid=70,gid=70', '--tmpfs', '/var/run/postgresql:rw,nosuid,size=4m,uid=70,gid=70', '-e', 'POSTGRES_USER=synthetic', '-e', 'POSTGRES_PASSWORD=synthetic-only', '-e', 'POSTGRES_DB=synthetic', 'postgres:17-alpine'], check=True, timeout=30)
        for _ in range(40):
            if subprocess.run(D + ['exec', name, 'pg_isready', '-U', 'synthetic'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5).returncode == 0: break
            time.sleep(.5)
        cmd = D + ['run', '--rm', '--name', name + '-client', '--network', 'container:' + name, *limits, '--user', '1000:1000', '--memory', '1536m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=128m,mode=1777', '-w', '/app']
        for selected in ['src', 'tests', 'scripts', 'migrations', 'node_modules', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'eslint.config.js', 'vitest.integration.config.ts', 'vitest.e2e.config.ts']:
            cmd += ['--mount', f'type=bind,src={ROOT / selected},dst=/app/{selected},readonly']
        cmd += ['--mount', f'type=bind,src={env},dst=/app/.env,readonly', 'node:26.13.1-bookworm-slim', 'env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/scratch', 'TMPDIR=/scratch', 'XDG_CACHE_HOME=/scratch', 'DATABASE_URL=postgresql://synthetic:synthetic-only@127.0.0.1:5432/synthetic', 'sh', '-c', opts.command]
        subprocess.run(cmd, check=True, timeout=240)
    finally:
        for target in [name + '-client', name]:
            subprocess.run(D + ['rm', '-f', target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        remaining = subprocess.check_output(D + ['ps', '-aq', '--filter', 'name=^/' + name], text=True, timeout=10)
        assert not remaining.strip(), 'disposable check resources remain'
