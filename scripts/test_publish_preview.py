import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from publish_preview import ASSETS, TAG, event_commit, validate_declaration, validate_dist, publish

COMMIT = "1" * 40
class GateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        data = b"verified sample archive"
        digest = hashlib.sha256(data).hexdigest()
        (self.path / ASSETS[0]).write_bytes(data)
        (self.path / ASSETS[1]).write_text(f"{digest}  {ASSETS[0]}\n")
        self.receipt = dict(version=1, commit=COMMIT, archive=ASSETS[0], sha256=digest, size=len(data))
        (self.path / ASSETS[2]).write_text(json.dumps(self.receipt))
    def test_exact_receipt(self):
        self.assertEqual(validate_dist(self.path,COMMIT), self.receipt["sha256"])
        with self.assertRaises(ValueError): validate_dist(self.path, "2"*40)
        self.receipt["size"] += 1
        (self.path/ASSETS[2]).write_text(json.dumps(self.receipt))
        with self.assertRaises(ValueError): validate_dist(self.path,COMMIT)
    def test_changed_archive_and_unexpected_member(self):
        (self.path/ASSETS[0]).write_bytes(b"other")
        with self.assertRaises(ValueError): validate_dist(self.path,COMMIT)
        (self.path/"extra").touch()
        with self.assertRaises(ValueError): validate_dist(self.path,COMMIT)
    def test_event_identity_and_declaration(self):
        env=dict(GITHUB_REPOSITORY="Aneesh495/runnel", GITHUB_REPOSITORY_ID="1499809478",
                 GITHUB_EVENT_NAME="push",GITHUB_REF="refs/heads/main",GITHUB_SHA=COMMIT)
        self.assertEqual(event_commit(env),COMMIT)
        for key in env:
            with self.assertRaises(ValueError): event_commit({**env,key:"bad"})
        self.assertEqual(validate_declaration(Path(__file__).resolve().parents[1]/"release/preview.json"),TAG)
    def test_declared_version_matches_locked_package_and_archive(self):
        root = Path(__file__).resolve().parents[1]
        package = json.loads((root / "package.json").read_text())
        lock = json.loads((root / "package-lock.json").read_text())
        version = package["version"]
        self.assertEqual(TAG, f"v{version}")
        self.assertEqual(ASSETS[0], f"{package['name']}-{version}.tgz")
        self.assertEqual(lock["version"], version)
        self.assertEqual(lock["packages"][""]["version"], version)
        self.assertEqual(validate_declaration(root / "release/preview.json"), TAG)

    def test_partial_release_never_overwritten(self):
        class Provider:
            def get_tag(self): return {"object":{"type":"commit","sha":COMMIT}}
            def get_release(self): return None
            def create(self,*args): raise AssertionError("unexpected mutation")
        with self.assertRaises(ValueError): publish(Provider(),COMMIT,self.path)
