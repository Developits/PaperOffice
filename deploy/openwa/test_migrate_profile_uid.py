import importlib.util
from pathlib import Path
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location(
    'migrate_profile_uid',
    Path(__file__).with_name('migrate-profile-uid.py'),
)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class MigrateProfileUidTest(unittest.TestCase):
    def test_dry_run_does_not_write_destination(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            src.mkdir()
            (src / 'session.json').write_text('{"ok":true}', encoding='utf-8')
            dst = root / 'dst'
            res = MODULE.migrate_profile(src, dst, apply=False)
            self.assertEqual(res['mode'], 'dry-run')
            self.assertEqual(res['fileCount'], 1)
            self.assertFalse(dst.exists())

    def test_apply_copies_verifies_hashes_and_rejects_nonempty_dest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            (src / 'nested').mkdir(parents=True)
            (src / 'nested' / 'data.bin').write_bytes(b'hello-openwa')
            dst = root / 'dst'
            res = MODULE.migrate_profile(src, dst, apply=True, chown=False)
            self.assertTrue(res['verified'])
            self.assertEqual((dst / 'nested' / 'data.bin').read_bytes(), b'hello-openwa')
            self.assertTrue((dst / 'manifest.sha256').is_file())
            with self.assertRaisesRegex(ValueError, 'DEST_NOT_EMPTY'):
                MODULE.migrate_profile(src, dst, apply=True, chown=False)

    def test_rejects_symlinks_and_quota_overflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            src.mkdir()
            (src / 'big.bin').write_bytes(b'x' * 200)
            with self.assertRaisesRegex(ValueError, 'PROFILE_QUOTA_EXCEEDED'):
                MODULE.migrate_profile(src, root / 'dst', max_bytes=100, apply=False)

            (src / 'link').symlink_to(src / 'big.bin')
            with self.assertRaisesRegex(ValueError, 'SYMLINK_FORBIDDEN'):
                MODULE.migrate_profile(src, root / 'dst2', max_bytes=1000, apply=False)


if __name__ == '__main__':
    unittest.main()
