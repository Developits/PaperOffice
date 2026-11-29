#!/usr/bin/env python3
"""Offline explicit Python/Pillow tool closure, no venv credentials/config copied."""
import os, pathlib, re, shutil, subprocess, sys, sysconfig, tempfile
import PIL
BASE = pathlib.Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='po-image-tools-', dir=os.environ['TMPDIR']) as tmp:
    ctx = pathlib.Path(tmp)
    target = ctx/'root/opt/image-python'
    (target/'bin').mkdir(parents=True)
    binary = pathlib.Path(sys.executable).resolve()
    shutil.copy2(binary, target/'bin/python3.14')
    stdlib = pathlib.Path(sysconfig.get_path('stdlib'))
    shutil.copytree(stdlib, target/'lib/python3.14', ignore=shutil.ignore_patterns('site-packages','__pycache__','test','tests','idlelib','tkinter','ensurepip'))
    packages = pathlib.Path(PIL.__path__[0]).parent
    dest = target/'lib/python3.14/site-packages'; dest.mkdir()
    for name in ['PIL', 'pillow.libs']:
        if (packages/name).exists(): shutil.copytree(packages/name, dest/name, ignore=shutil.ignore_patterns('__pycache__'))
    for lib in pathlib.Path(sys.base_prefix,'lib').glob('libpython3.14*.so*'):
        shutil.copy2(lib, target/'lib'/lib.name)
    for source in [binary, *dest.rglob('*.so')]:
        p = subprocess.run(['ldd',str(source)],capture_output=True,text=True,check=True)
        for item in set(re.findall(r'(/[^\s()]+)',p.stdout)):
            lib = pathlib.Path(item)
            if lib.is_file() and 'site-packages' not in str(lib) and not lib.name.startswith('libpython'):
                out = ctx/'root'/str(lib).lstrip('/'); out.parent.mkdir(parents=True,exist_ok=True); shutil.copy2(lib,out)
    (ctx/'Dockerfile').write_text('FROM paperoffice-native-scanner:local\nCOPY root/ /\nCOPY image-validator.py /validator/image-validator.py\n')
    shutil.copy2(BASE/'image-validator.py',ctx/'image-validator.py')
    subprocess.run(['sudo','-n','docker','build','--network=none','--pull=false','-t','paperoffice-image-tools:local',str(ctx)],check=True,timeout=180)
