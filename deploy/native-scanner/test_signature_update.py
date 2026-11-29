"""Synthetic orchestration tests; never evidence of cryptographic validity."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).with_name('signature_update.py')
sys.path.insert(0, str(SCRIPT.parent))
import signature_update as update


class UpdateTests(unittest.TestCase):
    def test_missing_required_database_preserves_current(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'store'
            root.mkdir(mode=0o755)
            (root / 'current').write_text('previous\n')
            source = Path(tmp) / 'candidate'
            source.mkdir()
            result = subprocess.run([sys.executable, str(SCRIPT), 'prepare', str(root), str(source)],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn('candidate_rejected', result.stdout)
            self.assertEqual((root / 'current').read_text(), 'previous\n')
            self.assertFalse((root / 'snapshots').exists() and list((root / 'snapshots').iterdir()))


class FilesystemTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'store'
        self.root.mkdir(mode=0o755)
        self.source = Path(self.temp.name) / 'source'
        self.source.mkdir()
        self.verifier = mock.patch.object(update, 'verify_database')
        self.verifier.start()
        self.addCleanup(self.verifier.stop)
        import time
        for name in update.DATABASES:
            header = f'ClamAV-VDB:date:1:1:1:{"0" * 32}:signed:builder:{int(time.time())}'
            (self.source / (name + '.cvd')).write_bytes(header.encode().ljust(512, b' ') + b'fixture')
            (self.source / (name + '-1.cvd.sign')).write_text('synthetic, not a signature')
        for path in self.source.iterdir():
            path.chmod(0o644)

    def prepared(self):
        return update.prepare(self.root, self.source)['snapshot']

    def test_snapshot_and_pointer_are_separate_and_immutable(self):
        identity = self.prepared()
        self.assertFalse((self.root / 'current').exists())
        update.promote(self.root, identity)
        self.assertEqual(update.current_id(self.root), identity)
        self.assertEqual((self.root / 'snapshots' / identity).stat().st_mode & 0o777, 0o555)

    def test_verification_failure_retains_last_good(self):
        old = self.prepared()
        update.promote(self.root, old)
        with mock.patch.object(update, 'verify_database', side_effect=ValueError('bad signature')):
            with self.assertRaises(ValueError):
                self.prepared()
        self.assertEqual(update.current_id(self.root), old)
        self.assertEqual(len(list((self.root / 'snapshots').iterdir())), 1)

    def test_expired_candidate_and_future_candidate_rejected(self):
        import time
        for epoch in (int(time.time()) - 8 * 86400, int(time.time()) + 3600):
            path = self.source / 'daily.cvd'
            path.write_bytes(f'ClamAV-VDB:date:1:1:1:{"0" * 32}:signed:builder:{epoch}'.encode().ljust(512, b' '))
            with self.assertRaises(ValueError):
                self.prepared()
            self.assertFalse((self.root / 'current').exists())

    def test_required_databases_and_signatures_rejected_when_missing(self):
        for name in update.DATABASES:
            for suffix in ('.cvd', '-1.cvd.sign'):
                path = self.source / (name + suffix)
                data = path.read_bytes()
                path.unlink()
                with self.assertRaises(OSError):
                    self.prepared()
                path.write_bytes(data)
                path.chmod(0o644)

    def test_symlinks_hardlinks_fifo_and_writable_files_denied(self):
        path = self.source / 'daily.cvd'
        data = path.read_bytes()
        for kind in ('symlink', 'hardlink', 'fifo', 'writable'):
            path.unlink()
            extra = self.source / 'extra'
            extra.write_bytes(data)
            if kind == 'symlink':
                path.symlink_to(extra)
            elif kind == 'hardlink':
                os.link(extra, path)
            elif kind == 'fifo':
                os.mkfifo(path)
            else:
                path.write_bytes(data)
                path.chmod(0o666)
            with self.assertRaises((ValueError, OSError)):
                self.prepared()
            path.unlink()
            extra.unlink()
            path.write_bytes(data)
            path.chmod(0o644)

    def test_tamper_before_promotion_reverified(self):
        identity = self.prepared()
        with mock.patch.object(update, 'verify_database', side_effect=ValueError('tampered')):
            with self.assertRaises(ValueError):
                update.promote(self.root, identity)
        self.assertFalse((self.root / 'current').exists())

    def test_concurrent_process_cannot_take_update_lock(self):
        with update.update_lock(self.root):
            process = subprocess.run([sys.executable, str(SCRIPT), 'prepare', str(self.root), str(self.source)],
                                     capture_output=True, text=True, timeout=5)
            self.assertEqual(process.returncode, 1)
        self.assertIsNotNone(self.prepared())

    def test_sigkill_before_commit_preserves_old_pointer_and_lock_recovers(self):
        old = self.prepared()
        update.promote(self.root, old)
        new = self.prepared()
        code = '''import os, signal, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import signature_update as u
u.verify_database = lambda path: None
replace = u.os.replace
def crash(source, target):
    os.kill(os.getpid(), signal.SIGKILL)
u.os.replace = crash
u.promote(Path(sys.argv[2]), sys.argv[3])
'''
        process = subprocess.run([sys.executable, '-c', code, str(SCRIPT.parent), str(self.root), new], timeout=5)
        self.assertEqual(process.returncode, -9)
        self.assertEqual(update.current_id(self.root), old)
        update.promote(self.root, new)
        self.assertEqual(update.current_id(self.root), new)

    def test_sigkill_after_commit_exposes_only_complete_snapshot(self):
        old = self.prepared()
        update.promote(self.root, old)
        new = self.prepared()
        code = '''import os, signal, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import signature_update as u
u.verify_database = lambda path: None
u.sync_directory = lambda path: os.kill(os.getpid(), signal.SIGKILL)
u.promote(Path(sys.argv[2]), sys.argv[3])
'''
        process = subprocess.run([sys.executable, '-c', code, str(SCRIPT.parent), str(self.root), new], timeout=5)
        self.assertEqual(process.returncode, -9)
        self.assertEqual(update.current_id(self.root), new)
        update.inspect_snapshot(self.root / 'snapshots' / new)
        self.assertTrue((self.root / 'snapshots' / old).exists())
        update.promote(self.root, old, rollback=True)

    def test_rename_failure_preserves_previous(self):
        old = self.prepared()
        update.promote(self.root, old)
        new = self.prepared()
        with mock.patch.object(update.os, 'replace', side_effect=OSError('rename failure')):
            with self.assertRaises(OSError):
                update.promote(self.root, new)
        self.assertEqual(update.current_id(self.root), old)

    def test_downgrade_requires_explicit_rollback(self):
        old = self.prepared()
        for name in update.DATABASES:
            path = self.source / (name + '.cvd')
            path.write_bytes(path.read_bytes().replace(b':date:1:', b':date:2:'))
            (self.source / (name + '-1.cvd.sign')).rename(self.source / (name + '-2.cvd.sign'))
        newer = self.prepared()
        update.promote(self.root, newer)
        with self.assertRaises(ValueError):
            update.promote(self.root, old)
        self.assertEqual(update.current_id(self.root), newer)
        update.promote(self.root, old, rollback=True)
        self.assertEqual(update.current_id(self.root), old)

    def test_cross_filesystem_snapshot_store_rejected(self):
        (self.root / 'snapshots').mkdir(mode=0o755)
        original = Path.stat
        def other_device(path, **kwargs):
            result = original(path, **kwargs)
            if path == self.root / 'snapshots':
                fields = list(result)
                fields[2] += 1
                return os.stat_result(fields)
            return result
        with mock.patch.object(Path, 'stat', autospec=True, side_effect=other_device):
            with self.assertRaises(ValueError):
                self.prepared()

    def test_real_verifier_requires_both_checks_and_rejects_timeout(self):
        self.verifier.stop()
        for failed_call in (1, 2):
            results = [subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 0)]
            results[failed_call - 1] = subprocess.CompletedProcess([], 1)
            with mock.patch.object(update.subprocess, 'run', side_effect=results) as runner:
                with self.assertRaises(ValueError):
                    update.verify_database(self.source / 'daily.cvd')
                self.assertEqual(runner.call_count, failed_call)
                self.assertEqual(runner.call_args_list[0].args[0][1], '--verify')
                if failed_call == 2:
                    self.assertEqual(runner.call_args_list[1].args[0][1], '--info')
        with mock.patch.object(update.subprocess, 'run', side_effect=subprocess.TimeoutExpired('sigtool', 120)):
            with self.assertRaises(subprocess.TimeoutExpired):
                update.verify_database(self.source / 'daily.cvd')
        self.verifier.start()

    def test_fsync_failure_rolls_back_pointer(self):
        old = self.prepared()
        update.promote(self.root, old)
        new = self.prepared()
        original = update.sync_directory
        failed = False
        def fail_once(path):
            nonlocal failed
            if path == self.root and not failed:
                failed = True
                raise OSError('injected disk failure')
            return original(path)
        with mock.patch.object(update, 'sync_directory', side_effect=fail_once):
            with self.assertRaises(OSError):
                update.promote(self.root, new)
        self.assertEqual(update.current_id(self.root), old)


if __name__ == '__main__':
    unittest.main()
