#!/usr/bin/env python3
"""Disposable offline daemon + separate bounded client; never starts pilot services."""
import json, os, pathlib, shutil, subprocess, tempfile, time, uuid
ROOT = pathlib.Path(__file__).resolve().parents[2]
D = ['sudo', '-n', 'docker']
IMAGE = 'paperoffice-native-scanner:local'
name = 'po-native-verify-' + uuid.uuid4().hex[:10]
def run(args, **kw):
    return subprocess.run(D + args, check=True, timeout=240, **kw)
common = ['--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000', '--cpus', '0.75', '--pids-limit', '64', '--ulimit', 'fsize=134217728:134217728', '--ulimit', 'nofile=128:128']
available_kib = int(next(x.split()[1] for x in pathlib.Path('/proc/meminfo').read_text().splitlines() if x.startswith('MemAvailable:')))
if available_kib < 1550000: raise RuntimeError('insufficient available memory for bounded clamd + isolated deployment')
with tempfile.TemporaryDirectory(prefix=name, dir=os.environ.get('TMPDIR', '/home/ubuntu/.hermes/cache/scratch')) as tmp:
    scratch = pathlib.Path(tmp)
    signatures = scratch / 'signatures'
    signatures.mkdir()
    # Fixed explicit public database files only. A snapshot, not host services.
    for filename in ['main.cvd', 'main.cld', 'daily.cvd', 'daily.cld', 'bytecode.cvd', 'bytecode.cld']:
        p = pathlib.Path('/var/lib/clamav') / filename
        if p.is_file(): shutil.copyfile(p, signatures / filename)
    scratch.chmod(0o755)
    signatures.chmod(0o755)
    volume = name + '-socket'
    try:
        run(['volume', 'create', '--driver', 'local', '--opt', 'type=tmpfs', '--opt', 'device=tmpfs', '--opt', 'o=size=1m,uid=1000,gid=1000,mode=770,noexec,nosuid', volume], stdout=subprocess.DEVNULL)
        mounts = ['--mount', f'type=bind,src={signatures},dst=/var/lib/clamav,readonly', '--mount', f'type=volume,src={volume},dst=/run/paperoffice-scanner']
        run(['run', '-d', '--name', name, *common, '--memory', '1536m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=96m,uid=1000,gid=1000,mode=700', *mounts, IMAGE], stdout=subprocess.DEVNULL)
        ready = False
        for _ in range(90):
            state = json.loads(subprocess.check_output(D + ['inspect', '--format', '{{json .State}}', name]))
            if state.get('Health', {}).get('Status') == 'healthy': ready = True; break
            if not state['Running']: break
            time.sleep(1)
        if not ready:
            run(['logs', '--tail', '25', name])
            raise RuntimeError('private scanner readiness failed')
        raw = json.loads(subprocess.check_output(D + ['inspect', '--format', '{{json .HostConfig}}', name]))
        assert raw['NetworkMode'] == 'none' and not raw['PortBindings'] and raw['ReadonlyRootfs']
        assert raw['Memory'] == 1536 * 1024 * 1024 and raw['CapDrop'] == ['ALL']
        run(['exec', name, 'id'])
        run(['exec', name, 'stat', '-c', '%a %u %g %n', '/run/paperoffice-scanner/clamd.sock', '/scratch'])
        client = ['run', '--rm', '--name', name + '-client', *common, '--memory', '512m', '--tmpfs', '/scratch:rw,noexec,nosuid,size=128m,uid=1000,gid=1000,mode=700', '-w', '/app', '--entrypoint', '/usr/bin/env', '--mount', f'type=bind,src={signatures},dst=/var/lib/clamav,readonly', '--mount', f'type=volume,src={volume},dst=/run/paperoffice-scanner,readonly']
        for filename in ['src', 'tests', 'node_modules', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'eslint.config.js']:
            client += ['--mount', f'type=bind,src={ROOT / filename},dst=/app/{filename},readonly']
        env = ['-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/scratch', 'TMPDIR=/scratch', 'XDG_CACHE_HOME=/scratch', 'RUN_PACKAGED_SCANNER=1', 'RUN_NATIVE_SCANNER=1', 'DATABASE_URL=postgresql://synthetic']
        def check(command, extra=()): run([*client, 'paperoffice-image-tools:local', *env, *extra, *command])
        check(['node_modules/.bin/vitest', 'run', 'tests/native/packaged-scanner.test.ts', 'tests/native/scanner.test.ts', '--cache=false', '--fileParallelism=false', '-t', '^(?!.*configured clamd daemon is unavailable).*'])
        for command in [['npm', 'run', 'typecheck'], ['npm', 'run', 'lint'], ['npm', 'run', 'build', '--', '--outDir', '/scratch/dist'], ['npm', 'test', '--', '--cache=false']]: check(command)
        run(['exec', name, 'cat', '/sys/fs/cgroup/memory.peak'])
        run(['kill', '--signal', 'KILL', name], stdout=subprocess.DEVNULL)
        check(['node_modules/.bin/vitest', 'run', 'tests/native/packaged-scanner.test.ts', '--cache=false'], ['EXPECT_SCANNER_UNAVAILABLE=1'])
        check(['node_modules/.bin/vitest', 'run', 'tests/native/scanner.test.ts', '--cache=false', '-t', 'configured clamd daemon is unavailable'])
        # Same persisted socket volume, newly started daemon: stale socket recovery.
        run(['start', name], stdout=subprocess.DEVNULL)
        for _ in range(90):
            state = json.loads(subprocess.check_output(D + ['inspect', '--format', '{{json .State}}', name]))
            if state.get('Health', {}).get('Status') == 'healthy': break
            time.sleep(1)
        check(['node_modules/.bin/vitest', 'run', 'tests/native/packaged-scanner.test.ts', '--cache=false'])
        # Expire only the disposable public DB snapshot after load: per-call guard
        # must deny even while clamd's already-loaded engine is still responsive.
        daily = next(p for p in signatures.iterdir() if p.name in ['daily.cld', 'daily.cvd'])
        with daily.open('r+b') as file:
            header = file.read(512).decode('ascii').strip().split(':')
            header[8] = '1'
            file.seek(0)
            file.write(':'.join(header).encode('ascii').ljust(512, b' '))
        check(['node_modules/.bin/vitest', 'run', 'tests/native/packaged-scanner.test.ts', '--cache=false'], ['EXPECT_SCANNER_UNAVAILABLE=1'])
        run(['stop', '-t', '20', name], stdout=subprocess.DEVNULL)
        run(['start', name], stdout=subprocess.DEVNULL)
        state = {'Running': True, 'ExitCode': 0}
        for _ in range(30):
            state = json.loads(subprocess.check_output(D + ['inspect', '--format', '{{json .State}}', name]))
            if not state['Running']: break
            time.sleep(1)
        assert not state['Running'] and state['ExitCode'] != 0, 'stale signature startup must fail'
        print(json.dumps({'privateDaemon': 'ready', 'outage': 'denied', 'restart': 'recovered', 'staleSignature': 'denied', 'staleStartup': 'denied', 'pilotTouched': False}))
    finally:
        subprocess.run(D + ['rm', '-f', name + '-client', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        run(['volume', 'rm', volume], stdout=subprocess.DEVNULL)
        remaining = subprocess.check_output(D + ['ps', '-aq', '--filter', 'name=^/' + name + '(-client)?$'], text=True).strip()
        if remaining: raise RuntimeError('disposable container cleanup failed')
        print('Disposable container/socket cleanup verified')
