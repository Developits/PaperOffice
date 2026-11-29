#!/usr/bin/env python3
"""Offline Linux/x86-64 packaging from installed trusted distribution tools.
Only an explicit binary/library closure and public ClamAV certificates is copied.
Never copies signatures, env files, repository source or Docker credentials.
"""
import os, pathlib, re, shutil, subprocess, tempfile
base = pathlib.Path(__file__).resolve().parent
scratch = os.environ.get('TMPDIR', '/home/ubuntu/.hermes/cache/scratch')
with tempfile.TemporaryDirectory(prefix='po-native-image-', dir=scratch) as tmp:
    ctx = pathlib.Path(tmp)
    def copy(source, dest=None):
        source = pathlib.Path(source)
        out = ctx / 'root' / (dest or str(source)).lstrip('/')
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, out)
        out.chmod(source.stat().st_mode & 0o777)
    for binary in ['/usr/sbin/clamd', '/usr/bin/clamdscan', '/usr/bin/qpdf']:
        copy(binary, '/usr/bin/clamdscan.real' if binary.endswith('/clamdscan') else None)
        output = subprocess.check_output(['ldd', binary], text=True)
        for lib in set(re.findall(r'(/[^\s()]+)', output)):
            copy(lib)
    for cert in pathlib.Path('/etc/clamav/certs').iterdir():
        if cert.is_file(): copy(str(cert))
    for name in ['Dockerfile', 'clamd.conf', 'clamdscan']:
        shutil.copyfile(base / name, ctx / name)
    (ctx / 'clamdscan').chmod(0o755)
    subprocess.run(['sudo', '-n', 'docker', 'build', '--network=none', '--pull=false', '-t', 'paperoffice-native-scanner:local', str(ctx)], check=True, timeout=180)
