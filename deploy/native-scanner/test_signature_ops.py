import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('signature_ops.py')


class OperationsTests(unittest.TestCase):
    def test_unconfigured_oneshot_is_fail_closed_and_private(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            result = subprocess.run([sys.executable, str(SCRIPT), '--state-dir', str(root),
                                     '--deployment', str(root / 'absent')], capture_output=True, text=True)
            self.assertEqual(result.returncode, 3)
            self.assertEqual(json.loads(result.stdout)['reason'], 'NOT_CONFIGURED')
            self.assertEqual(json.loads((root / 'status.json').read_text())['state'], 'invalid')
            self.assertEqual(os.stat(root / 'status.json').st_mode & 0o777, 0o600)

    def test_messaging_health_does_not_require_scanner(self):
        import importlib.util
        from unittest.mock import patch
        spec = importlib.util.spec_from_file_location('pilot_ops', SCRIPT.parent.parent / 'pilot-ops.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(module, 'ROOT', root), patch.object(module, 'SERVICES', []), \
                    patch.object(module.urllib.request, 'urlopen', side_effect=OSError):
                result = module.health(26)
            self.assertEqual(result['scanner']['reason'], 'NOT_CONFIGURED')
            self.assertNotIn('scanner_signatures', result['checks'])
            import signature_ops
            deployment = root / 'configured.json'
            deployment.write_text('{}')
            with patch.object(module, 'ROOT', root), patch.object(module, 'SERVICES', []), \
                    patch.object(module.urllib.request, 'urlopen', side_effect=OSError), \
                    patch.object(signature_ops, 'DEFAULT_DEPLOYMENT', deployment), \
                    patch.object(signature_ops, 'DEFAULT_STATE', root):
                configured = module.health(26)
            self.assertFalse(configured['checks']['scanner_signatures'])
            self.assertTrue(configured['scanner']['enabled'])

    def test_lifecycle_lock_permissions_and_stale_status(self):
        import fcntl
        import time
        from signature_ops import stored_status
        from test_signature_monitor import synthetic_header
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            snapshot = root / 'snapshot'
            snapshot.mkdir()
            header = snapshot / 'daily.cvd'
            deployment = root / 'deployment.json'
            deployment.write_text(json.dumps(dict(daemon_snapshot=str(snapshot),
                client_snapshot=str(snapshot), accepted_deployment=True)))
            deployment.chmod(0o600)
            state = root / 'state'
            def invoke():
                result = subprocess.run([sys.executable, str(SCRIPT), '--state-dir', str(state),
                    '--deployment', str(deployment)], capture_output=True, text=True, timeout=5)
                return result.returncode, json.loads(result.stdout)
            try:
                for age, expected, code in [(60, 'fresh', 0), (200000, 'warning', 1),
                                            (700000, 'expired', 2), (-60, 'invalid', 3),
                                            (60, 'fresh', 0)]:
                    snapshot.chmod(0o700)
                    if header.exists():
                        header.chmod(0o600)
                    header.write_bytes(synthetic_header(int(time.time()) - age))
                    header.chmod(0o444)
                    snapshot.chmod(0o555)
                    actual_code, result = invoke()
                    self.assertEqual((actual_code, result['state']), (code, expected))
                    self.assertTrue(result['transition'])
                self.assertEqual(stored_status(state, deployment)['state'], 'fresh')
                status = state / 'status.json'
                data = json.loads(status.read_text())
                data['checked_at'] -= 901
                status.write_text(json.dumps(data))
                self.assertEqual(stored_status(state, deployment)['state'], 'invalid')
                with open(state / '.update.lock', 'r+') as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.assertEqual(invoke()[1]['reason'], 'LOCAL_IO_OR_LOCK_FAILURE')
                state.chmod(0o755)
                self.assertEqual(invoke()[1]['reason'], 'LOCAL_IO_OR_LOCK_FAILURE')
                state.chmod(0o700)
                snapshot.chmod(0o700)
                header.chmod(0o644)
                snapshot.chmod(0o555)
                self.assertEqual(invoke()[1]['state'], 'invalid')
            finally:
                snapshot.chmod(0o700)


if __name__ == '__main__':
    unittest.main()
