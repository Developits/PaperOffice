#!/usr/bin/env python3
"""Reproduce STEP TWO evidence without touching the live stack."""
import datetime, json, os, pathlib, re, subprocess
ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRATCH = pathlib.Path(os.environ['TMPDIR'])
steps = [
    ('image-tools-build', ['python3','deploy/native-scanner/build-image-tools.py']),
    ('worker-build', ['python3','deploy/native-scanner/build-worker-local.py']),
    ('validator-build', ['sudo','-n','docker','build','--network=none','--pull=false','-f','deploy/native-scanner/Dockerfile.validator','-t','paperoffice-validator:local','deploy/native-scanner']),
    ('source-checks', ['python3','deploy/native-scanner/verify-checks.py']),
    ('image-fixtures', ['python3','deploy/native-scanner/verify-images.py']),
    ('worker-images', ['python3','deploy/native-scanner/verify-worker.py','--images-only','--evidence',str(SCRATCH/'po-step-two-worker-images.json')]),
    ('worker-downloads', ['python3','deploy/native-scanner/verify-worker.py','--downloads-only','--evidence',str(SCRATCH/'po-step-two-worker-downloads.json')]),
    ('full-native', ['python3','deploy/native-scanner/verify-worker.py','--evidence',str(SCRATCH/'po-step-two-worker-full.json')]),
]
evidence = {'startedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'commands':[],'steps':{},'pilotTouched':False}
for label, command in steps:
    result = subprocess.run(command,cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=300)
    log = SCRATCH/f'po-step-two-{label}.log'; log.write_text(result.stdout)
    entry = {'label':label,'command':command,'exitCode':result.returncode,'log':str(log)}
    evidence['commands'].append(entry)
    if label == 'source-checks':
        entry['testSummaries'] = re.findall(r'Tests\s+(\d+) passed',re.sub(r'\x1b\[[0-9;]*m','',result.stdout))
        entry['knownGupshupFixtureStderr'] = 'TypeError: pool.query is not a function' in result.stdout
    if label == 'image-fixtures' and result.returncode == 0: evidence['steps']['imageFixtures'] = json.loads(result.stdout)
    if label in ('worker-images','worker-downloads'):
        path = SCRATCH/('po-step-two-worker-images.json' if label == 'worker-images' else 'po-step-two-worker-downloads.json')
        if path.exists(): evidence['steps'][label] = json.loads(path.read_text())
    if label == 'full-native':
        if result.returncode and 'insufficient available memory for bounded clamd' in result.stdout:
            entry['status'] = 'blocked-unchanged-memory-floor'
            entry['requiredAvailableKiB'] = 1550000
            entry['availableKiBAfter'] = int(next(x.split()[1] for x in pathlib.Path('/proc/meminfo').read_text().splitlines() if x.startswith('MemAvailable:')))
        elif result.returncode == 0: evidence['steps']['fullNative'] = json.loads((SCRATCH/'po-step-two-worker-full.json').read_text())
        else: raise RuntimeError(f'{label}: {log}')
    elif result.returncode:
        raise RuntimeError(f'{label} failed: {log}')
    print(label, result.returncode, flush=True)
# Only safe selected configuration outcomes are retained, never credential values.
names = subprocess.check_output(['sudo','-n','docker','ps','--format','{{.Names}}'],text=True).splitlines()
restrictions = []
for name in names:
    if name.startswith('paperoffice-pilot-') and any(part in name for part in ('api','worker','scheduler')):
        raw = json.loads(subprocess.check_output(['sudo','-n','docker','inspect',name],text=True))[0]
        env = dict(item.split('=',1) for item in raw['Config']['Env'] if '=' in item)
        safe = {'container':name,'messagingOnly':env.get('LIVE_MESSAGING_ONLY')=='true','sensitiveIntakeDisabled':env.get('DIRECT_SENSITIVE_MEDIA_ENABLED')=='false','developerAllowlistConfigured':bool(env.get('LIVE_PILOT_WA_ALLOWLIST'))}
        assert all(safe[k] for k in ('messagingOnly','sensitiveIntakeDisabled','developerAllowlistConfigured'))
        restrictions.append(safe)
evidence['pilotRestrictionsReadback'] = restrictions
evidence['finishedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
evidence['status'] = 'scoped-passed-full-native-blocked' if evidence['commands'][-1].get('status') else 'passed'
path = SCRATCH/'po-step-two-evidence.json'; path.write_text(json.dumps(evidence,indent=2)+'\n')
print('Evidence:',path)
