#!/usr/bin/env python3
"""Actual ordinary-image worker entrypoint acceptance, synthetic/offline only.
No live stack changes. JSON evidence contains keys/safety assertions, not secrets.
"""
import argparse, base64, io, json, os, pathlib, shutil, struct, subprocess, tempfile, time, uuid, zlib
try:
    from PIL import Image
except ModuleNotFoundError:
    Image = None
ROOT = pathlib.Path(__file__).resolve().parents[2]
D = ['sudo', '-n', 'docker']
APP = 'paperoffice-worker-intake:local'
NATIVE = 'paperoffice-native-scanner:local'
PARSER = 'paperoffice-validator:local'
args = argparse.ArgumentParser()
args.add_argument('--images-only', action='store_true', help='isolated real image decoder + ordinary worker; AV is explicitly a test fixture, not native acceptance')
args.add_argument('--downloads-only', action='store_true', help='test real worker download admission without native daemon (no successful staging)')
args.add_argument('--openwa-developer', action='store_true', help='explicit synthetic signed v5 intake and developer media provider; never a live selector')
args.add_argument('--red', action='store_true', help='prove actual worker fails benign PDF without validator')
args.add_argument('--evidence', default='/home/ubuntu/.hermes/cache/scratch/paperoffice-worker-intake-evidence.json')
opts = args.parse_args()
if opts.openwa_developer and (opts.downloads_only or opts.red):
    args.error('--openwa-developer supports the full native or explicitly image-only topology, not Meta download/red modes')
name = 'po-worker-intake-' + uuid.uuid4().hex[:10]
containers, volumes = [], []
evidence = {'run': name, 'pilotTouched': False, 'actualWorkerEntrypoint': ['node', 'dist/worker.js'], 'cases': [], 'containers': []}
if opts.openwa_developer:
    evidence['intake'] = 'signed synthetic native-v5 / explicit developer media / durable pg-boss worker'
    evidence['bootstrapScope'] = 'ordinary dist/worker.js and production runtime factory; explicit developer-staging mode, no provider bootstrap'
def run(cmd, **kw):
    return subprocess.run(D + cmd, check=True, timeout=240, **kw)
def output(cmd):
    return subprocess.check_output(D + cmd, text=True, timeout=30)
def inspect(n): return json.loads(output(['inspect', n]))[0]
def mount(src, dst, ro=True): return ['--mount', f'type=bind,src={src},dst={dst}' + (',readonly' if ro else '')]
def vol(v, dst, ro=False): return ['--mount', f'type=volume,src={v},dst={dst}' + (',readonly' if ro else '')]
common = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--cpus', '0.6', '--ulimit', 'nofile=128:128', '--ulimit', 'fsize=134217728:134217728']
def start(suffix, options, image, command=()):
    n = name + '-' + suffix
    containers.append(n)
    run(['run', '-d', '--name', n, *common, *options, image, *command], stdout=subprocess.DEVNULL)
    return n
def volume(suffix, size, uid=1000, gid=1000):
    v = name + '-' + suffix; volumes.append(v)
    run(['volume', 'create', '--driver', 'local', '--opt', 'type=tmpfs', '--opt', 'device=tmpfs', '--opt', f'o=size={size},uid={uid},gid={gid},mode=770,noexec,nosuid', v], stdout=subprocess.DEVNULL)
    return v
def pdf(pages, embedded=None):
    objects = ['<< /Type /Catalog /Pages 2 0 R >>', f'<< /Type /Pages /Count {pages} /Kids [' + ' '.join(f'{i+3} 0 R' for i in range(pages)) + '] >>']
    objects += ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> >>'] * pages
    if embedded is not None:
        objects[0] = '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(eicar.txt) 5 0 R] >> >> >>'
        objects += [f'<< /Type /EmbeddedFile /Length {len(embedded)} >>\nstream\n{embedded}\nendstream', '<< /Type /Filespec /F (eicar.txt) /EF << /F 4 0 R >> >>']
    text = '%PDF-1.7\n'; offsets = [0]
    for i, obj in enumerate(objects): offsets.append(len(text)); text += f'{i+1} 0 obj\n{obj}\nendobj\n'
    xref = len(text)
    text += f'xref\n0 {len(offsets)}\n0000000000 65535 f \n' + ''.join(f'{o:010} 00000 n \n' for o in offsets[1:])
    return (text + f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n').encode()
# Baseline exact pilot IDs/start times, no environment values.
pilot = [n for n in output(['ps', '--format', '{{.Names}}']).splitlines() if n.startswith('paperoffice-pilot-') or n == 'paperoffice-openwa-pilot']
before = {n: (inspect(n)['Id'], inspect(n)['State']['StartedAt']) for n in pilot}
available_kib = int(next(line.split()[1] for line in pathlib.Path('/proc/meminfo').read_text().splitlines() if line.startswith('MemAvailable:')))
evidence['availableKiBBefore'] = available_kib
if not opts.red and not opts.downloads_only and not opts.images_only and available_kib < 1550000:
    evidence.update(status='blocked', scope='full native ClamAV/PDF matrix not started', requiredAvailableKiB=1550000,
                    cleanupVerified=True, pilotIdsAndStartTimesUnchanged=before == {n: (inspect(n)['Id'], inspect(n)['State']['StartedAt']) for n in pilot})
    pathlib.Path(opts.evidence).write_text(json.dumps(evidence, indent=2) + '\n')
    raise RuntimeError(f'insufficient available memory: {available_kib} KiB < unchanged 1550000 KiB floor; evidence: {opts.evidence}')
if (opts.downloads_only or opts.images_only) and available_kib < 600000: raise RuntimeError('insufficient available memory for download-only deployment')
with tempfile.TemporaryDirectory(prefix=name, dir=os.environ.get('TMPDIR', '/home/ubuntu/.hermes/cache/scratch')) as tmp:
    root = pathlib.Path(tmp); root.chmod(0o755)
    signatures = root / 'signatures'; signatures.mkdir(mode=0o755)
    fixtures = root / 'fixtures'; fixtures.mkdir(mode=0o755)
    synthetic = root / 'synthetic'; synthetic.mkdir(mode=0o755)
    (synthetic / 'key').write_bytes(os.urandom(32)); (synthetic / 'key').chmod(0o644)
    (synthetic / 'google.json').write_text(json.dumps({'client_email': 'synthetic@invalid.example', 'private_key': 'synthetic-not-a-real-key', 'token_uri': 'http://127.0.0.1:18991/forbidden-token'}))
    for filename in ['main.cvd', 'main.cld', 'daily.cvd', 'daily.cld', 'bytecode.cvd', 'bytecode.cld']:
        p = pathlib.Path('/var/lib/clamav') / filename
        if p.is_file(): shutil.copyfile(p, signatures / filename)
    (fixtures / 'valid.pdf').write_bytes(pdf(1))
    (fixtures / 'pages.pdf').write_bytes(pdf(3))
    (fixtures / 'valid.png').write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY1kAAAAASUVORK5CYII='))
    if Image is not None:
        for filename, fmt, size in [('valid.png','PNG',(4,3)), ('valid.jpg','JPEG',(4,3)), ('budget.png','PNG',(2100,2100))]:
            buffer = io.BytesIO(); Image.new('RGB',size,'white').save(buffer,fmt); (fixtures / filename).write_bytes(buffer.getvalue())
    else:
        fixtures.chmod(0o777)
        try:
            gen_script = (
                "from PIL import Image; "
                "Image.new('RGB',(4,3),'white').save('/fixtures/valid.png','PNG'); "
                "Image.new('RGB',(4,3),'white').save('/fixtures/valid.jpg','JPEG'); "
                "Image.new('RGB',(2100,2100),'white').save('/fixtures/budget.png','PNG')"
            )
            run([
                'run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
                '--security-opt', 'no-new-privileges', '--user', '1000:1000',
                '--memory', '256m', '--cpus', '0.5', '--pids-limit', '32',
                '--mount', f'type=bind,src={fixtures},dst=/fixtures',
                '--entrypoint', '/opt/image-python/bin/python3.14', 'paperoffice-image-tools:local', '-c', gen_script,
            ], stdout=subprocess.DEVNULL)
        finally:
            fixtures.chmod(0o755)
    bad = bytearray((fixtures / 'valid.png').read_bytes()); bad[16:24] = struct.pack('>II',100000,100000); bad[29:33] = struct.pack('>I',zlib.crc32(bad[12:29])); (fixtures / 'huge.png').write_bytes(bad)
    (fixtures / 'malformed.png').write_bytes(b'\x89PNG\r\n\x1a\ninvalid')
    shutil.copyfile(fixtures / 'valid.png', fixtures / 'quota.png')
    raw = (fixtures / 'valid.png').read_bytes(); pos = 8; chunks = []
    while pos < len(raw):
        size = int.from_bytes(raw[pos:pos+4], 'big'); kind = raw[pos+4:pos+8]; data = raw[pos+8:pos+8+size]; pos += size+12
        if kind == b'IDAT': data = zlib.compress(bytes(8*1024**2))
        chunks.append(struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)))
    (fixtures / 'decoded-overflow.png').write_bytes(raw[:8]+b''.join(chunks))
    (fixtures / 'truncated.jpg').write_bytes((fixtures / 'valid.jpg').read_bytes()[:-12])
    (fixtures / 'malformed.pdf').write_bytes(b'%PDF-1.7\ninvalid synthetic document')
    (fixtures / 'eicar.pdf').write_bytes(pdf(1, 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'))
    (fixtures / 'oversize.pdf').write_bytes(b'%PDF-' + b' ' * (1024 * 1024))
    for mode in ['header', 'chunked', 'gzip', 'stalled']:
        shutil.copyfile(fixtures / 'oversize.pdf', fixtures / f'download-{mode}.pdf')
    try:
        db = start('db', ['--network', 'none', '--user', '70:70', '--memory', '256m', '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,size=128m,uid=70,gid=70', '--tmpfs', '/var/run/postgresql:rw,nosuid,size=4m,uid=70,gid=70', '-e', 'POSTGRES_USER=synthetic', '-e', 'POSTGRES_PASSWORD=synthetic-only', '-e', 'POSTGRES_DB=synthetic'], 'postgres:17-alpine')
        for _ in range(40):
            if subprocess.run(D + ['exec', db, 'pg_isready', '-U', 'synthetic', '-d', 'synthetic'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0: break
            time.sleep(.5)
        scanner_socket = volume('clamd', '1m'); validator_socket = volume('validator', '1m')
        uid = int(output(['run', '--rm', '--network', 'none', '--entrypoint', 'id', APP, '-u']).strip())
        gid = int(output(['run', '--rm', '--network', 'none', '--entrypoint', 'id', APP, '-g']).strip())
        staging = volume('staging', '32m', uid, gid)
        # Runtime image app UID/GID are discovered, not assumed.
        ids = output(['run', '--rm', '--network', 'none', '--entrypoint', 'id', APP]).strip()
        evidence['workerIdentity'] = ids
        env = {'DATABASE_URL': 'postgresql://synthetic:synthetic-only@127.0.0.1:5432/synthetic', 'ENVIRONMENT': 'synthetic', 'PROVIDER_MODE': 'live', 'WHATSAPP_PROVIDER': 'meta', 'SCANNER_MODE': 'native', 'SCANNER_SOCKET_PATH': '/run/paperoffice-validator/validate.sock', 'TEMP_STORAGE_ROOT': '/staging', 'TEMP_ENCRYPTION_KEY_FILE': '/synthetic/key', 'FIELD_ENCRYPTION_KEY_FILE': '/synthetic/key', 'GOOGLE_APPLICATION_CREDENTIALS_FILE': '/synthetic/google.json', 'META_BASE_URL': 'http://127.0.0.1:18991', 'META_ALLOWED_DOWNLOAD_HOSTS': '127.0.0.1', 'META_ACCESS_TOKEN': 'synthetic-only', 'MAX_FILE_BYTES': '1048576', 'MAX_PAGES': '2', 'DIRECT_SENSITIVE_MEDIA_ENABLED': 'true', 'DISK_HIGH_WATERMARK': '99', 'STAGING_MIN_FREE_BYTES': '1048576'}
        if opts.openwa_developer:
            env.update(OPENWA_NATIVE_VERIFY='true', WHATSAPP_PROVIDER='openwa',
                       OPENWA_MEDIA_MODE='developer-staging', OPENWA_BASE_URL='http://127.0.0.1:18991',
                       OPENWA_API_KEY='synthetic-only', OPENWA_SESSION_ID='synthetic',
                       OPENWA_WEBHOOK_SECRET='synthetic-hook', LIVE_PILOT_WA_ALLOWLIST='12345678900')
            evidence['intake'] = 'signed synthetic native-v5 / explicit developer media / durable pg-boss worker'
        envargs = [a for k, v in env.items() for a in ['-e', f'{k}={v}']]
        appoptions = ['--network', 'container:' + db, '--user', f'{uid}:{gid}', '--group-add', '1000', '--memory', '384m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=16m,mode=1777', *envargs, *mount(synthetic, '/synthetic'), *vol(staging, '/staging'), *vol(validator_socket, '/run/paperoffice-validator', True)]
        def harness(fixture, expected=''):
            n = name + '-harness'; containers.append(n)
            p = run(['run', '--rm', '--name', n, *common, *appoptions, *mount(ROOT / 'deploy/native-scanner/worker-intake-harness.mjs', '/harness.mjs'), *mount(fixtures, '/fixtures'), APP, 'node', '/harness.mjs', fixture, expected], capture_output=True, text=True)
            print(p.stdout, end='')
            return json.loads(p.stdout.strip().splitlines()[-1])
        harness('init')
        worker_command = ['node', 'dist/worker.js']
        evidence['actualWorkerEntrypoint'] = worker_command
        worker = start('worker', appoptions, APP, worker_command)
        for _ in range(40):
            if 'worker ready' in output(['logs', worker]): break
            if not inspect(worker)['State']['Running']: raise RuntimeError(output(['logs', worker]))
            time.sleep(.5)
        if opts.images_only:
            parser = start('image-validator', ['--network', 'none', '--user', '1000:1000', '--memory', '256m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=96m,uid=1000,gid=1000,mode=700', *vol(validator_socket, '/run/paperoffice-validator'), '--entrypoint', '/usr/local/bin/node'], PARSER, ['--input-type=module', '-e', "import {startValidator} from '/validator/security/validator-service.js'; await startValidator({socketPath:'/run/paperoffice-validator/validate.sock',clamBinary:'/bin/true',maxBytes:1048576,maxPages:2}); console.log('private validator ready');"])
            for _ in range(40):
                if 'private validator ready' in output(['logs', parser]): break
                time.sleep(.25)
            for fixture, expected in [('valid.png','STAGED'),('valid.jpg','STAGED'),('huge.png','QUARANTINED'),('budget.png','QUARANTINED'),('malformed.png','QUARANTINED'),('truncated.jpg','QUARANTINED'),('decoded-overflow.png','QUARANTINED'),('quota.png','RETRY')]:
                evidence['cases'].append(harness(fixture, expected))
            if opts.openwa_developer:
                run(['kill', '--signal', 'KILL', parser], stdout=subprocess.DEVNULL)
                shutil.copyfile(fixtures / 'valid.png', fixtures / 'parser-outage.png')
                evidence['cases'].append(harness('parser-outage.png', 'RETRY'))
                shutil.copyfile(fixtures / 'valid.png', fixtures / 'consent-denied.png')
                evidence['cases'].append(harness('consent-denied.png', 'BLOCKED'))
            raw = inspect(parser); host = raw['HostConfig']
            assert host['NetworkMode'] == 'none' and not host['PortBindings']
            assert all(m['Destination'] == '/run/paperoffice-validator' for m in raw['Mounts'] if m['Type'] != 'tmpfs')
            assert not any(e.startswith(('GOOGLE_', 'META_', 'DATABASE_', 'FIELD_', 'TEMP_ENCRYPTION')) for e in raw['Config']['Env'])
            evidence['containers'].append({'image':raw['Image'],'networkMode':host['NetworkMode'],'readOnly':host['ReadonlyRootfs'],'memoryBytes':host['Memory'],'noAppSecretsOrMounts':True})
            evidence['status'] = 'passed'; evidence['scope'] = 'image-validation-only; AV /bin/true test fixture, no fresh ClamAV/signature acceptance'
        if not opts.red and not opts.downloads_only and not opts.images_only:
            # Fixture transforms in a separate no-secret, no-network tool container.
            for qargs in [['--object-streams=generate', '/fixtures/pages.pdf', '/fixtures/compressed.pdf'], ['--encrypt', '', 'synthetic-owner', '256', '--', '/fixtures/valid.pdf', '/fixtures/encrypted.pdf']]:
                run(['run', '--rm', *common, '--network', 'none', '--user', '1000:1000', '--memory', '128m', '--entrypoint', '/usr/bin/qpdf', *mount(fixtures, '/fixtures', False), NATIVE, *qargs], stdout=subprocess.DEVNULL)
            daemon = start('clamd', ['--network', 'none', '--user', '1000:1000', '--memory', '1536m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=96m,uid=1000,gid=1000,mode=700', *mount(signatures, '/var/lib/clamav'), *vol(scanner_socket, '/run/paperoffice-scanner')], NATIVE)
            for _ in range(120):
                state = inspect(daemon)['State']
                if state.get('Health', {}).get('Status') == 'healthy': break
                if not state['Running']: raise RuntimeError(output(['logs', daemon]))
                time.sleep(1)
            assert inspect(daemon)['State']['Health']['Status'] == 'healthy'
            parser = start('validator', ['--network', 'none', '--user', '1000:1000', '--memory', '256m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=96m,uid=1000,gid=1000,mode=700', *mount(signatures, '/var/lib/clamav'), *vol(scanner_socket, '/run/paperoffice-scanner', True), *vol(validator_socket, '/run/paperoffice-validator')], PARSER)
            for _ in range(40):
                if 'private validator ready' in output(['logs', parser]): break
                if not inspect(parser)['State']['Running']: raise RuntimeError(output(['logs', parser]))
                time.sleep(.25)
            assert 'private validator ready' in output(['logs', parser])
        if opts.downloads_only:
            for fixture, expected in [('download-header.pdf', 'QUARANTINED'), ('download-chunked.pdf', 'QUARANTINED'), ('download-gzip.pdf', 'QUARANTINED'), ('download-stalled.pdf', 'RETRY')]:
                started = time.monotonic()
                result = harness(fixture, expected)
                result['elapsedSeconds'] = time.monotonic() - started
                if fixture == 'download-stalled.pdf': assert 29 <= result['elapsedSeconds'] < 45
                evidence['cases'].append(result)
            for n in [worker, db]:
                raw = inspect(n); host = raw['HostConfig']
                assert host['ReadonlyRootfs'] and host['CapDrop'] == ['ALL']
                evidence['containers'].append({'name': n, 'image': raw['Image'], 'command': raw['Config']['Cmd'], 'networkMode': host['NetworkMode'], 'memoryBytes': host['Memory'], 'readOnlyRootfs': host['ReadonlyRootfs']})
            evidence['status'] = 'passed'
            evidence['scope'] = 'download-admission-only; native validator deliberately absent; no staging success claimed'
        elif not opts.images_only:
            evidence['cases'].append(harness('valid.pdf', 'STAGED'))
        if not opts.red and not opts.downloads_only and not opts.images_only:
            for fixture, expected in [('valid.png', 'STAGED'), ('valid.jpg', 'STAGED'), ('huge.png', 'QUARANTINED'), ('budget.png', 'QUARANTINED'), ('malformed.png', 'QUARANTINED'), ('truncated.jpg', 'QUARANTINED'), ('decoded-overflow.png', 'QUARANTINED'), ('quota.png', 'RETRY'), ('malformed.pdf', 'QUARANTINED'), ('compressed.pdf', 'QUARANTINED'), ('encrypted.pdf', 'QUARANTINED'), ('eicar.pdf', 'QUARANTINED'), ('oversize.pdf', 'QUARANTINED'), ('download-header.pdf', 'QUARANTINED'), ('download-chunked.pdf', 'QUARANTINED'), ('download-gzip.pdf', 'QUARANTINED'), ('download-stalled.pdf', 'RETRY')]:
                if opts.openwa_developer and fixture.startswith('download-'):
                    continue  # Meta streaming admission cases are not Easy API data-URL responses.
                evidence['cases'].append(harness(fixture, expected))
            evidence['scannerPeakBytes'] = int(output(['exec', daemon, 'cat', '/sys/fs/cgroup/memory.peak']).strip())
            daily = next(p for p in signatures.iterdir() if p.name in ['daily.cld', 'daily.cvd'])
            with daily.open('rb') as f: original_header = f.read(512)
            header = original_header.decode('ascii').strip().split(':'); header[8] = '1'
            with daily.open('r+b') as f: f.write(':'.join(header).encode('ascii').ljust(512, b' '))
            shutil.copyfile(fixtures / 'valid.pdf', fixtures / 'stale-signatures.pdf')
            evidence['cases'].append(harness('stale-signatures.pdf', 'RETRY'))
            with daily.open('r+b') as f: f.write(original_header)
            # Separate AV outage while PDF transport is alive.
            run(['kill', '--signal', 'KILL', daemon], stdout=subprocess.DEVNULL)
            shutil.copyfile(fixtures / 'valid.pdf', fixtures / 'av-outage.pdf')
            evidence['cases'].append(harness('av-outage.pdf', 'RETRY'))
            run(['start', daemon], stdout=subprocess.DEVNULL)
            for _ in range(120):
                if inspect(daemon)['State'].get('Health', {}).get('Status') == 'healthy': break
                time.sleep(1)
            assert inspect(daemon)['State']['Health']['Status'] == 'healthy'
            shutil.copyfile(fixtures / 'valid.pdf', fixtures / 'recovered.pdf')
            evidence['cases'].append(harness('recovered.pdf', 'STAGED'))
            # A live socket whose service stops responding must hit the absolute
            # client deadline through the real worker (not only a unit timeout).
            run(['pause', parser], stdout=subprocess.DEVNULL)
            shutil.copyfile(fixtures / 'valid.pdf', fixtures / 'validator-timeout.pdf')
            timeout_started = time.monotonic()
            evidence['cases'].append(harness('validator-timeout.pdf', 'RETRY'))
            evidence['validatorTimeoutSeconds'] = time.monotonic() - timeout_started
            assert 24 <= evidence['validatorTimeoutSeconds'] < 50
            run(['unpause', parser], stdout=subprocess.DEVNULL)
            # Parser outage with AV independently healthy, same worker/socket.
            assert inspect(daemon)['State']['Health']['Status'] == 'healthy'
            run(['kill', '--signal', 'KILL', parser], stdout=subprocess.DEVNULL)
            shutil.copyfile(fixtures / 'valid.pdf', fixtures / 'pdf-outage.pdf')
            evidence['cases'].append(harness('pdf-outage.pdf', 'RETRY'))
            if opts.openwa_developer:
                shutil.copyfile(fixtures / 'valid.png', fixtures / 'consent-denied.png')
                evidence['cases'].append(harness('consent-denied.png', 'BLOCKED'))
            for n in [daemon, parser, worker, db]:
                raw = inspect(n); host = raw['HostConfig']; keys = sorted(e.split('=', 1)[0] for e in raw['Config']['Env'])
                safe = not any(m['Destination'] in ['/var/run/docker.sock', '/run/docker.sock'] for m in raw['Mounts'])
                if n in [daemon, parser]:
                    assert host['NetworkMode'] == 'none' and not host['PortBindings']
                    assert not any(k.startswith(('GOOGLE_', 'META_', 'DATABASE_', 'FIELD_', 'TEMP_ENCRYPTION')) for k in keys)
                    assert all(m['Destination'] in ['/var/lib/clamav', '/run/paperoffice-scanner', '/run/paperoffice-validator'] for m in raw['Mounts'] if m['Type'] != 'tmpfs')
                assert safe and host['ReadonlyRootfs'] and host['CapDrop'] == ['ALL']
                evidence['containers'].append({'name': n, 'image': raw['Image'], 'command': raw['Config']['Cmd'], 'entrypoint': raw['Config']['Entrypoint'], 'environmentKeysOnly': keys, 'mounts': [{'destination': m['Destination'], 'readOnly': not m['RW'], 'type': m['Type']} for m in raw['Mounts']], 'networkMode': host['NetworkMode'], 'memoryBytes': host['Memory'], 'readOnlyRootfs': host['ReadonlyRootfs'], 'noDockerSocket': safe, 'noAppSecretsInScanner': n in [daemon, parser]})
            evidence['workerLogs'] = output(['logs', worker]).splitlines()
            evidence['status'] = 'passed'
    except Exception as exc:
        evidence['status'] = 'failed'; evidence['errorType'] = type(exc).__name__
        if isinstance(exc, subprocess.CalledProcessError):
            print(exc.stdout or '', exc.stderr or '')
        raise
    finally:
        for n in reversed(containers): subprocess.run(D + ['rm', '-f', n], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        for v in reversed(volumes): subprocess.run(D + ['volume', 'rm', v], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        assert not output(['ps', '-aq', '--filter', 'name=^/' + name]).strip()
        assert not any(v in output(['volume', 'ls', '-q']).splitlines() for v in volumes)
        evidence['cleanupVerified'] = True
        after = {n: (inspect(n)['Id'], inspect(n)['State']['StartedAt']) for n in pilot}
        assert before == after
        evidence['pilotIdsAndStartTimesUnchanged'] = True
        pathlib.Path(opts.evidence).write_text(json.dumps(evidence, indent=2) + '\n')
        print('Evidence:', opts.evidence)
