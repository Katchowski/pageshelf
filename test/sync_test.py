"""Exercise the actual client against a disposable server, never the operator's configuration."""

import json
import os
import secrets
import subprocess
import tempfile
import unittest
import urllib.request
from pathlib import Path


class ImportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = dict(os.environ, HOME=tmp.name)
        self.config = self.home / ".config/pageshelf/sync.env"
        self.config.parent.mkdir(parents=True)
        self.file = self.home / "notes.html"
        self.file.write_text(
            "<title>Notes &amp; maps</title><h1>One</h1>", encoding="utf8"
        )

    def client(self, *args, ok=True):
        result = subprocess.run(
            ["python3", "sync.py", *args],
            check=False,
            capture_output=True,
            env=self.env,
            text=True,
        )
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        return result.stdout

    def launch(self):
        self.admin = secrets.token_hex(32)
        self.ingest = secrets.token_hex(32)
        env = dict(
            self.env,
            ADMIN_KEY=self.admin,
            INGEST_KEY=self.ingest,
            HOST="127.0.0.1",
            PORT="0",
            DATA_DIR=str(self.home / "db"),
        )
        server = subprocess.Popen(
            ["node", "server.mjs"], stdout=subprocess.PIPE, text=True, env=env
        )
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, 10)
        self.addCleanup(server.terminate)
        self.url = "http://127.0.0.1:" + server.stdout.readline().split()[-1]
        self.config.write_text(f"PAGESHELF_URL={self.url}\nINGEST_KEY={self.ingest}\n")
        self.config.chmod(0o600)

    def library(self):
        req = urllib.request.Request(
            self.url + "/api/v1/pages",
            headers={"Authorization": "Bearer " + self.admin},
        )
        with urllib.request.urlopen(req) as response:
            return json.load(response)

    def test_backfill_repeat_and_future(self):
        self.assertIn("Queued", self.client("queue", "Maps", self.file))
        self.assertIn("1 pending", self.client("plan"))
        self.client("sync", ok=False)
        self.launch()
        self.assertIn("1 verified", self.client("sync"))
        self.assertIn("0 verified", self.client("sync"))
        rows = self.library()
        self.assertEqual(
            [(r["category"], r["title"]) for r in rows], [("Maps", "Notes & maps")]
        )
        self.file.write_text("<p>Second</p>")
        self.client("queue", "Maps", self.file)
        self.assertIn("1 verified", self.client("sync"))
        self.assertEqual(len(self.library()), 2)

    def test_bad_perms_and_wrong_key_cannot_upload(self):
        self.launch()
        self.client("queue", "Design", self.file)
        self.config.chmod(0o644)
        self.client("sync", ok=False)
        self.config.chmod(0o600)
        self.config.write_text(
            f"PAGESHELF_URL={self.url}\nINGEST_KEY={secrets.token_hex(32)}\n"
        )
        self.client("sync", ok=False)
        self.assertEqual(self.library(), [])

    def test_no_broad_scan_or_symlinks(self):
        self.assertIn("0 pending", self.client("plan"))
        symlink = self.home / "link.html"
        symlink.symlink_to(self.file)
        self.client("queue", "../escape", self.file, ok=False)
        self.client("queue", "Maps", symlink, ok=False)
        self.assertIn("0 pending", self.client("plan"))


if __name__ == "__main__":
    unittest.main()
