"""Run with python3 on a POSIX host. No Docker daemon or network required."""

import os
from pathlib import Path
import re
import runpy
import stat
import tempfile
import unittest


module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "init-search.py"))
initialize = module["initialize"]


class SearchTemplateTest(unittest.TestCase):
    def test_nonpublic_template(self):
        marker = "a" * 64
        settings = module["SETTINGS"].format(secret=marker)
        self.assertEqual(settings.count(marker), 1)
        self.assertIn(f'  secret_key: "{marker}"', settings.splitlines())
        for line in ("  public_instance: false", "  enable_metrics: false",
                     "  debug: false", "    - json"):
            self.assertIn(line, settings.splitlines())

    def test_compose_uses_private_healthcheck(self):
        config = Path(__file__).resolve().parents[1] / "compose.search-private.yaml"
        lines = [line.strip() for line in config.read_text(encoding="utf-8").splitlines()]
        self.assertIn('GRANIAN_ACCESS_LOG: "false"', lines)
        self.assertIn("- no-new-privileges:true", lines)
        self.assertIn("driver: none", lines)
        self.assertTrue(any("http://127.0.0.1:8080/healthz" in line for line in lines))
        self.assertNotIn("ports:", lines)


@unittest.skipUnless(os.name == "posix", "requires POSIX permissions and file ownership")
class SearchSettingsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # CI may be unprivileged. Use only a temporary directory and the caller's IDs.
        initialize.__globals__.update(SEARCH_UID=os.geteuid(), SEARCH_GID=os.getegid())

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.private = self.root / "private"
        self.path = self.private / "search-settings.yml"

    def test_new_install(self):
        initialize(self.private)
        self.assertEqual(stat.S_IMODE(self.private.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o400)
        self.assertEqual(self.path.stat().st_nlink, 1)
        contents = self.path.read_text()
        self.assertTrue(bool(re.search(r'^  secret_key: "[0-9a-f]{64}"$', contents, re.M)))
        for flag in ("public_instance: false", "enable_metrics: false", "- json", "debug: false"):
            self.assertIn(flag, contents)
        initialize(self.root / "second")
        self.assertFalse(contents == (self.root / "second/search-settings.yml").read_text())

    def test_no_rotation_or_file_left_behind(self):
        initialize(self.private)
        before = self.path.stat().st_ino
        with self.assertRaises(FileExistsError):
            initialize(self.private)
        self.assertEqual(before, self.path.stat().st_ino)
        self.assertEqual(list(self.private.iterdir()), [self.path])

    def test_refuses_shared_directory(self):
        self.private.mkdir()
        self.private.chmod(0o755)
        with self.assertRaises(PermissionError):
            initialize(self.private)
        self.assertFalse(self.path.exists())

    def test_refuses_redirected_directory(self):
        self.private.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(PermissionError):
            initialize(self.private)
        self.assertFalse((self.root / self.path.name).exists())

    def test_preserves_existing_symlink(self):
        self.private.mkdir(mode=0o700)
        target = self.root / "unrelated"
        self.path.symlink_to(target)
        with self.assertRaises(FileExistsError):
            initialize(self.private)
        self.assertFalse(target.exists())
        self.assertTrue(self.path.is_symlink())


if __name__ == "__main__":
    unittest.main()
