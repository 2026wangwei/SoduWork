"""Exercise the actual candidate command and its failure paths without live services."""

import hashlib
import json
import subprocess
import sys
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import build


class Candidates(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()

    def test_empty_workspace_rebuild_and_overwrite_protection(self):
        command = [*build.PYTHON, HERE / "build.py"]
        for directory in ("first", "second"):
            subprocess.run([*command, directory], cwd=self.root, check=True, timeout=180)
        first = self.root / "first"
        listing = json.loads((first / "compatibility.json").read_bytes())
        archives = [listing[kind]["file"] for kind in ("author", "sdk")]
        files = {path.name: path.read_bytes() for path in first.iterdir()}
        self.assertEqual(set(files), {*archives, "compatibility.json", "SHA256SUMS"})
        self.assertEqual(files, {path.name: path.read_bytes() for path in (self.root / "second").iterdir()})
        for name in archives:
            self.assertIn(hashlib.sha256(files[name]).hexdigest()[:12], name)
        self.assertEqual(files["SHA256SUMS"].decode().splitlines(),
                         [f"{hashlib.sha256(files[name]).hexdigest()}  {name}"
                          for name in sorted([*archives, "compatibility.json"])])
        self.assertIn(listing["sdk"]["version"], archives[1])
        self.assertEqual(listing["sdk"]["databaseMinimumPython"], "3.11")
        self.assertFalse(listing["ppmExample"]["targets"]["standalone"]["compatible"])
        failed = subprocess.run([*command, first], cwd=self.root, capture_output=True, timeout=30, check=False)
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(files, {path.name: path.read_bytes() for path in first.iterdir()})

    def test_partial_write_is_cleaned_up_before_retry(self):
        output = self.root / "candidate"
        files = {"sdk.zip": b"content", "SHA256SUMS": b"sums"}
        original = Path.open

        def fail_last(path, *args, **kwargs):
            if path.name == "SHA256SUMS":
                raise OSError("No space left")
            return original(path, *args, **kwargs)

        with patch.object(Path, "open", fail_last), self.assertRaises(OSError):
            build.write_candidates(output, files)
        self.assertFalse(output.exists())
        with self.assertRaises(TypeError):
            build.write_candidates(output, {**files, "SHA256SUMS": None})
        self.assertFalse(output.exists())
        build.write_candidates(output, files)
        self.assertEqual({item.name: item.read_bytes() for item in output.iterdir()}, files)

    def test_corrupt_archives_stop_before_extraction(self):
        archive, target = self.root / "bad.zip", self.root / "output"
        nested = {"component/file": b"changed", "component/SHA256SUMS": build.sums({"file": b"original"})}
        for files in [
            {"file": b"missing digest"},
            {"file": b"changed", "SHA256SUMS": build.sums({"file": b"original"})},
            {"../outside": b"unexpected", "SHA256SUMS": build.sums({"../outside": b"unexpected"})},
            {**nested, "SHA256SUMS": build.sums(nested)},
        ]:
            with zipfile.ZipFile(archive, "w") as package:
                for name, contents in files.items():
                    package.writestr(name, contents)
            with self.assertRaises(ValueError):
                build.unpack(archive, target)
            self.assertFalse(target.exists())
            self.assertFalse((self.root / "outside").exists())


if __name__ == "__main__":
    unittest.main()
