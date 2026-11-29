#!/usr/bin/env python3
"""Synthetic image fixtures; execute decoder only in bounded offline container."""
import io, json, os, pathlib, struct, subprocess, tempfile, zlib
from PIL import Image
ROOT = pathlib.Path(__file__).resolve().parents[2]
D = ['sudo', '-n', 'docker']
with tempfile.TemporaryDirectory(prefix='po-images-', dir=os.environ['TMPDIR']) as tmp:
    root = pathlib.Path(tmp); root.chmod(0o755)
    def image(name, fmt, size=(4, 3)):
        b = io.BytesIO(); Image.new('RGB', size, 'white').save(b, fmt); (root/name).write_bytes(b.getvalue())
    image('valid.png', 'PNG'); image('valid.jpg', 'JPEG')
    image('budget.png', 'PNG', (2100, 2100))
    (root/'malformed.png').write_bytes(b'\x89PNG\r\n\x1a\ninvalid')
    b = bytearray((root/'valid.png').read_bytes()); b[16:24] = struct.pack('>II', 100000, 100000); b[29:33] = struct.pack('>I', zlib.crc32(b[12:29])); (root/'huge.png').write_bytes(b)
    (root/'truncated.jpg').write_bytes((root/'valid.jpg').read_bytes()[:-12])
    image('wrong.gif', 'GIF')
    # Correct small IHDR, but an IDAT stream decoding far beyond its raster.
    b = (root/'valid.png').read_bytes(); pos = 8; chunks = []
    while pos < len(b):
        size = int.from_bytes(b[pos:pos+4], 'big'); kind = b[pos+4:pos+8]; data = b[pos+8:pos+8+size]; pos += size+12
        if kind == b'IDAT': data = zlib.compress(bytes(8 * 1024**2))
        chunks.append(struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)))
    (root/'decoded-overflow.png').write_bytes(b[:8]+b''.join(chunks))
    results = []
    for name, mime, expected in [('valid.png','image/png',0),('valid.jpg','image/jpeg',0),('malformed.png','image/png',1),('huge.png','image/png',1),('budget.png','image/png',1),('truncated.jpg','image/jpeg',1),('wrong.gif','image/gif',1),('decoded-overflow.png','image/png',1),('valid.png','image/jpeg',1)]:
        p = subprocess.run(D+['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--user','1000:1000','--memory','256m','--cpus','1','--pids-limit','32','--ulimit','fsize=1048576:1048576','--tmpfs','/scratch:rw,noexec,nosuid,size=4m,uid=1000,gid=1000', '--mount',f'type=bind,src={root},dst=/fixtures,readonly','--mount',f'type=bind,src={ROOT / "deploy/native-scanner/image-validator.py"},dst=/image-validator.py,readonly','--entrypoint','/opt/image-python/bin/python3.14','paperoffice-image-tools:local','-I','/image-validator.py','/fixtures/'+name,mime],capture_output=True,text=True,timeout=10)
        result = {'fixture': name, 'mime': mime, 'exitCode': p.returncode, 'expected': expected}; results.append(result)
        assert p.returncode == expected, (result,p.stderr)
    print(json.dumps({'status':'passed','cases':results,'sandbox':{'network':'none','memoryBytes':268435456,'cpu':1,'pids':32,'readOnly':True}},indent=2))
