#!/usr/bin/env python3
"""Build ordinary runtime Dockerfile from an explicit secret-free source context."""
import os, pathlib, shutil, subprocess, tempfile
root = pathlib.Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(prefix='po-worker-build-', dir=os.environ.get('TMPDIR', '/home/ubuntu/.hermes/cache/scratch')) as tmp:
    ctx = pathlib.Path(tmp)
    for name in ['Dockerfile', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'src', 'migrations']:
        p = root / name
        if p.is_dir(): shutil.copytree(p, ctx / name)
        else: shutil.copyfile(p, ctx / name)
    subprocess.run(['sudo', '-n', 'docker', 'build', '--network=none', '--pull=false', '--target', 'runtime', '-t', 'paperoffice-worker-intake:local', str(ctx)], check=True, timeout=240)
