"""Run with python3 -B tools/contracts/connector-read/test_build_author_kit.py."""

import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

if __package__:
    from . import build_author_kit as kit
else:
    import build_author_kit as kit


class KitArchive(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='author-kit-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.out = self.root / 'sample.zip'
        # Build synthetic first-party sources. Exercise the actual pinned npm
        # files without copying unrelated data or modifying installed packages.
        for src in kit.SOURCES.values():
            self.put(src, b'public\n')
        for name, (_, _, paths) in kit.PACKAGES.items():
            for filename in ('package.json', *paths):
                src = f'{kit.MODULES}/{name}/{filename}'
                self.put(src, kit.read(kit.ROOT / src))
        self.put('client/package-lock.json', kit.read(kit.ROOT / 'client/package-lock.json'))

    def put(self, name, data):
        path = self.root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(data)
        return path

    def refused(self):
        with self.assertRaises((OSError, ValueError)):
            kit.build(self.out, self.root)
        self.assertFalse(self.out.exists())

    def test_reproducible_sorted_archive_with_independent_checksums(self):
        digest = kit.build(self.out, self.root)
        self.assertEqual(digest, hashlib.sha256(self.out.read_bytes()).hexdigest())
        os.utime(self.root / 'LICENSE', (1, 1))
        second = self.root / 'second.zip'
        self.assertEqual(kit.build(second, self.root), digest)
        self.assertEqual(self.out.read_bytes(), second.read_bytes())
        with zipfile.ZipFile(self.out) as archive:
            names = archive.namelist()
            self.assertEqual(names, sorted(set(names)))
            self.assertTrue(set(kit.SOURCES).issubset(names))
            for name in names:
                self.assertNotIn('..', name.split('/'))
                self.assertFalse(name.startswith('/'))
                self.assertNotRegex(name, r'[:\\]')
            self.assertEqual(json.loads(archive.read('package.json')), {'private': True, 'type': 'commonjs'})
            self.assertIn(b'.main(process.argv.slice(2))', archive.read('connector.cjs'))
            manifest = ''.join(f'{hashlib.sha256(archive.read(p)).hexdigest()}  {p}\n'
                               for p in names if p != 'SHA256SUMS')
            self.assertEqual(archive.read('SHA256SUMS').decode('ascii'), manifest)

    def test_only_reviewed_dependency_bytes_and_no_install_hooks(self):
        self.put(f'{kit.MODULES}/ajv/dist/extra.js', b'local-file')
        self.put(f'{kit.MODULES}/fast-uri/test/example.js', b'local-file')
        self.put(f'{kit.EXAMPLES}/observations.policy.example.json', b'local-file')
        self.put(f'{kit.TOOLS}/kit/.env', b'local-file')
        source = self.root / kit.MODULES / 'ajv/package.json'
        pkg = json.loads(source.read_bytes())
        pkg.update(scripts={'postinstall': 'local-file'}, main='local-file', exports='local-file')
        source.write_text(json.dumps(pkg), encoding='utf8')
        kit.build(self.out, self.root)
        with zipfile.ZipFile(self.out) as archive:
            for name in archive.namelist():
                self.assertNotIn(b'local-file', archive.read(name))
                self.assertFalse(name.endswith(('.env', '.map', '.test.js', '.d.ts', 'package-lock.json')))
            for name in kit.PACKAGES:
                prefix = f'{kit.MODULES}/{name}/'
                self.assertTrue(any(p.lower() == prefix + 'license' for p in archive.namelist()))
                metadata = json.loads(archive.read(prefix + 'package.json'))
                self.assertEqual(metadata['name'], name)
                self.assertNotIn('scripts', metadata)

    def test_missing_or_modified_runtime_and_license_fail_before_publication(self):
        runtime = self.root / kit.MODULES / 'ajv/dist/core.js'
        data = runtime.read_bytes()
        runtime.write_bytes(data + b'// modified')
        self.refused()
        runtime.write_bytes(data)
        (self.root / kit.MODULES / 'require-from-string/license').unlink()
        self.refused()

    def test_installed_and_locked_versions_must_match_the_reviewed_versions(self):
        dependency = self.root / kit.MODULES / 'fast-uri/package.json'
        original = dependency.read_bytes()
        dependency.write_bytes(b'{"name":"fast-uri","version":"0.0.1"}')
        self.refused()
        dependency.write_bytes(original)
        lock = self.root / 'client/package-lock.json'
        packages = json.loads(lock.read_bytes())
        packages['packages']['node_modules/ajv']['version'] = '0.0.1'
        lock.write_text(json.dumps(packages), encoding='utf8')
        self.refused()

    def test_oversized_missing_and_hard_linked_input(self):
        path = self.root / 'LICENSE'
        path.write_bytes(b'x' * (kit.MAX_FILE_BYTES + 1))
        self.refused()
        path.unlink()
        self.refused()
        os.link(self.put('other', b'other'), path)
        self.refused()

    def test_open_descriptor_must_match_the_original_source(self):
        path = self.root / 'LICENSE'
        swapped = self.put('replacement', b'swapped')
        original = os.open

        def opening(filename, flags):
            if Path(filename) == path:
                swapped.replace(path)
            return original(filename, flags)

        with patch.object(kit.os, 'open', side_effect=opening):
            self.refused()

    def test_path_and_descriptor_can_report_different_change_times(self):
        path = self.root / 'LICENSE'
        original = os.fstat
        offsets = iter((1, 1, 1, 2))

        def descriptor(fd):
            info = original(fd)
            return SimpleNamespace(st_ino=info.st_ino, st_dev=info.st_dev, st_nlink=info.st_nlink,
                                   st_size=info.st_size, st_mtime_ns=info.st_mtime_ns,
                                   st_ctime_ns=info.st_ctime_ns + next(offsets))

        with patch.object(kit.os, 'fstat', side_effect=descriptor):
            self.assertEqual(kit.read(path), b'public\n')
            with self.assertRaisesRegex(ValueError, 'Source file changed'):
                kit.read(path)

    def test_path_must_still_identify_the_open_file_after_reading(self):
        path = self.root / 'LICENSE'
        other = self.put('replacement', path.read_bytes())
        with patch.object(Path, 'lstat', side_effect=[path.lstat(), other.lstat()]):
            with self.assertRaisesRegex(ValueError, 'Source file replaced'):
                kit.read(path)

    def test_cli_reports_fixed_diagnostics_without_source_data(self):
        for error, hint in ((kit.KitError('Source file changed'), 'Source file changed'),
                            (OSError(2, 'private input', '/private/source'), 'errno 2'),
                            (ValueError('private input'), 'Check the reviewed sources')):
            with self.subTest(hint=hint), patch.object(kit, 'build', side_effect=error), \
                    patch('sys.argv', ['builder', 'out.zip']), patch('sys.stderr', new_callable=io.StringIO) as errors:
                with self.assertRaises(SystemExit) as failure:
                    kit.main()
                self.assertEqual(failure.exception.code, 2)
                self.assertIn(hint, errors.getvalue())
                self.assertNotIn('private', errors.getvalue())

    def test_interrupted_write_leaves_no_partial_archive(self):
        before = set(self.root.iterdir())
        with patch.object(kit.os, 'fsync', side_effect=OSError('Disk full')):
            self.refused()
        self.assertEqual(set(self.root.iterdir()), before)

    def test_existing_output_and_wrong_suffix_are_preserved(self):
        self.out.write_bytes(b'existing')
        with self.assertRaises(FileExistsError):
            kit.build(self.out, self.root)
        self.assertEqual(self.out.read_bytes(), b'existing')
        self.out = self.root / 'wrong.json'
        self.refused()

    def test_no_links_into_or_out_of_the_kit(self):
        target = self.root / 'LICENSE'
        target.unlink()
        try:
            target.symlink_to(self.put('external', b'outside'))
        except OSError:
            if os.name == 'nt':
                self.skipTest('Windows symlink creation unavailable')
            raise
        self.refused()
        target.unlink()
        target.write_bytes(b'public')
        directory = self.root / 'third-party'
        actual = self.root / 'moved'
        directory.rename(actual)
        directory.symlink_to(actual, target_is_directory=True)
        self.refused()
        directory.unlink()
        actual.rename(directory)
        self.out.symlink_to(self.root / 'missing')
        self.refused()
        self.assertFalse((self.root / 'missing').exists())
        (self.root / 'alias').symlink_to(directory, target_is_directory=True)
        self.out = self.root / 'alias/out.zip'
        self.refused()
        self.assertFalse((directory / 'out.zip').exists())


if __name__ == '__main__':
    unittest.main()
