#!/usr/bin/env python3
import importlib
import pathlib
import subprocess
import sys
import json
from unittest.mock import patch
import tempfile
import unittest


def synthetic_header(epoch_value):
    fields = [
        'ClamAV-VDB',
        'synthetic-build',
        '1',
        '1',
        '1',
        '0' * 32,
        '0' * 64,
        'synthetic-builder',
        str(epoch_value),
    ]
    return (':'.join(fields) + '\n').encode('ascii')


class SignatureMonitorCliTests(unittest.TestCase):
    def test_cli_reports_fresh_header(self):
        with tempfile.TemporaryDirectory() as root:
            path = pathlib.Path(root) / 'daily.cvd'
            import time
            path.write_bytes(synthetic_header(int(time.time()) - 3600))
            result = subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name('signature_monitor.py')), str(path)], capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)['state'], 'fresh')


class SignatureMonitorTests(unittest.TestCase):
    def setUp(self):
        self.module = importlib.import_module('signature_monitor')
        self.now = 1_800_000_000
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.root = pathlib.Path(self.tempdir.name)

    def write_header(self, name, epoch_value):
        path = self.root / name
        path.write_bytes(synthetic_header(epoch_value))
        return path

    def test_fresh_header_is_fresh(self):
        path = self.write_header('daily.cld', self.now - 3600)
        path.write_bytes(synthetic_header(self.now - 3600).ljust(512, b' ') + b'not-read-database-body')
        health = self.module.classify_signature(path, now=self.now)
        self.assertEqual(health['state'], 'fresh')

    def test_two_day_old_header_is_warning(self):
        path = self.write_header('daily.cld', self.now - 2 * 86400)
        health = self.module.classify_signature(path, now=self.now)
        self.assertEqual(health['state'], 'warning')

    def test_header_older_than_seven_days_is_expired(self):
        path = self.write_header('daily.cld', self.now - 7 * 86400 - 60)
        health = self.module.classify_signature(path, now=self.now)
        self.assertEqual(health['state'], 'expired')

    def test_header_beyond_future_tolerance_is_invalid(self):
        path = self.write_header('daily.cld', self.now + 7200)
        health = self.module.classify_signature(path, now=self.now)
        self.assertEqual(health['state'], 'invalid')

    def test_missing_header_is_invalid(self):
        health = self.module.classify_signature(self.root / 'missing.cld', now=self.now)
        self.assertEqual(health['state'], 'invalid')

    def test_malformed_header_is_invalid(self):
        path = self.write_header('daily.cld', 'synthetic-not-an-epoch')
        health = self.module.classify_signature(path, now=self.now)
        self.assertEqual(health['state'], 'invalid')

    def test_truncated_header_and_malformed_metadata_fail_closed(self):
        path = self.root / 'daily.cld'
        headers = [synthetic_header(self.now).replace(b':1:1:1:', b':bad:1:1:'),
                   synthetic_header(self.now).replace(b'0' * 32, b'z' * 32),
                   b'ClamAV-VDB:' + b'x' * (512 - len(synthetic_header(self.now))) + synthetic_header(self.now)[len(b'ClamAV-VDB:'):-1] + b'0\n']
        for header in headers:
            with self.subTest(header=header):
                path.write_bytes(header)
                self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], 'invalid')

    def test_epoch_cut_at_read_limit_is_invalid(self):
        prefix = synthetic_header(self.now).rsplit(b':', 1)[0] + b':'
        prefix = prefix.replace(b'synthetic-build', b'x' * (502 - len(prefix) + len(b'synthetic-build')), 1)
        path = self.root / 'daily.cld'
        path.write_bytes(prefix + b'18000000000\n')
        self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], 'invalid')

    def test_empty_metadata_is_invalid(self):
        path = self.root / 'daily.cld'
        path.write_bytes(('ClamAV-VDB:::::::builder:' + str(self.now)).encode())
        self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], 'invalid')

    def test_exact_boundaries_and_any_future_fail_closed(self):
        for age, state in [(0, 'fresh'), (172799, 'fresh'), (172800, 'warning'),
                           (604800, 'warning'), (604801, 'expired'), (-1, 'invalid')]:
            with self.subTest(age=age):
                path = self.write_header('daily.cvd', self.now - age)
                self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], state)

    def test_rejects_bad_magic_epoch_and_non_ascii(self):
        for header in [synthetic_header(self.now).replace(b'ClamAV-VDB', b'Unknown-VDB'),
                       synthetic_header('1e9'), synthetic_header('NaN'), synthetic_header('0'),
                       synthetic_header('-1'), synthetic_header(self.now) + b'\xff']:
            with self.subTest(header=header):
                path = self.root / 'daily.cld'
                path.write_bytes(header)
                self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], 'invalid')

    def test_symlink_directory_and_fifo_fail_closed(self):
        import os
        target = self.write_header('daily.cld', self.now)
        link = self.root / 'link'
        link.symlink_to(target)
        fifo = self.root / 'fifo'
        os.mkfifo(fifo)
        for path in [link, self.root, fifo]:
            with self.subTest(path=path.name):
                self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], 'invalid')

    def test_single_read_requests_only_512_bytes(self):
        path = self.write_header('daily.cld', self.now)
        with patch.object(self.module.os, 'read', wraps=self.module.os.read) as read:
            self.assertEqual(self.module.classify_signature(path, now=self.now)['state'], 'fresh')
            self.assertEqual(read.call_count, 1)
            self.assertEqual(read.call_args.args[1], 512)

    def test_cli_exit_statuses_and_sanitized_output(self):
        import time
        for age, state, code in [(172900, 'warning', 1), (604900, 'expired', 2), (-3600, 'invalid', 3)]:
            with self.subTest(state=state):
                path = self.write_header('daily.cld', int(time.time()) - age)
                result = subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name('signature_monitor.py')), str(path)],
                                        capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, code)
                self.assertEqual(json.loads(result.stdout)['state'], state)
                self.assertEqual(result.stderr, '')
                self.assertNotIn(str(path), result.stdout)
        result = subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name('signature_monitor.py')), str(self.root / 'missing')],
                                capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 3)
        self.assertEqual(json.loads(result.stdout)['state'], 'invalid')

    def test_header_read_is_bounded_to_512_bytes(self):
        path = self.root / 'large.cld'
        path.write_bytes(b'x' * 4096)
        self.assertEqual(len(self.module.read_signature_header(path)), 512)


if __name__ == '__main__':
    unittest.main(verbosity=2)
