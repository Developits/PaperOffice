#!/usr/bin/env python3
"""Build ordinary runtime worker image offline from an explicit secret-free source context."""
import os
import pathlib
import shutil
import subprocess
import tempfile

BASE_RUNTIME = 'sha256:8a8ffd5f685d9e754058c8d5e129399a318305f7e65ed9d655724a490f274ec2'
root = pathlib.Path(__file__).resolve().parents[2]
assert (root / 'package-lock.json').is_file(), 'package-lock.json required'

with tempfile.TemporaryDirectory(
    prefix='po-worker-build-',
    dir=os.environ.get('TMPDIR', '/home/ubuntu/.hermes/cache/scratch'),
) as tmp:
    ctx = pathlib.Path(tmp)
    ctx.chmod(0o755)
    dist_dir = ctx / 'dist'
    dist_dir.mkdir(mode=0o777)
    dist_dir.chmod(0o777)

    compile_cmd = [
        'sudo', '-n', 'docker', 'run', '--rm', '--network=none', '--read-only',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=1000:1000',
        '--memory=1024m', '--cpus=1', '--pids-limit=64', '-w', '/app',
        '--mount', f'type=bind,src={root / "src"},dst=/app/src,readonly',
        '--mount', f'type=bind,src={root / "node_modules"},dst=/app/node_modules,readonly',
        '--mount', f'type=bind,src={root / "package.json"},dst=/app/package.json,readonly',
        '--mount', f'type=bind,src={root / "tsconfig.json"},dst=/app/tsconfig.json,readonly',
        '--mount', f'type=bind,src={root / "tsconfig.build.json"},dst=/app/tsconfig.build.json,readonly',
        '--mount', f'type=bind,src={dist_dir},dst=/out',
        'node:26.13.1-bookworm-slim',
        'npx', '--no-install', 'tsc', '-p', 'tsconfig.build.json', '--outDir', '/out',
    ]
    subprocess.run(compile_cmd, check=True, timeout=120)

    shutil.copytree(root / 'migrations', ctx / 'migrations')
    shutil.copyfile(root / 'package.json', ctx / 'package.json')
    (ctx / 'Dockerfile').write_text(
        f'FROM {BASE_RUNTIME}\n'
        'USER root\n'
        'RUN rm -rf /app/dist /app/migrations\n'
        'COPY --chown=app:app dist ./dist\n'
        'COPY --chown=app:app migrations ./migrations\n'
        'COPY --chown=app:app package.json ./\n'
        'USER app\n',
        encoding='utf-8',
    )
    subprocess.run(
        ['sudo', '-n', 'docker', 'build', '--network=none', '--pull=false',
         '-t', 'paperoffice-worker-intake:local', str(ctx)],
        check=True,
        timeout=120,
    )
