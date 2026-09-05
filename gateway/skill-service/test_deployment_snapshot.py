import io
import os
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

from deployment_guard import DeploymentFailure
from deployment_snapshot import ASSETS, MAX_BYTES, extract_assets, release_snapshot


def make_archive(entries):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for name, kind, data in entries:
            info = tarfile.TarInfo(name)
            info.type = kind
            info.size = len(data) if kind == tarfile.REGTYPE else 0
            if kind == tarfile.SYMTYPE:
                info.linkname = "../../outside"
            archive.addfile(info, io.BytesIO(data) if info.size else None)
    stream.seek(0)
    return stream


class DeploymentSnapshotTests(unittest.TestCase):
    def test_rejects_traversal_links_duplicates_and_unrequested_data(self):
        for name, kind in (("../outside", tarfile.REGTYPE), ("/outside", tarfile.REGTYPE),
                           ("gateway/skill-service/skills/../../../../outside", tarfile.REGTYPE),
                           ("gateway\\skill-service\\skills\\outside", tarfile.REGTYPE),
                           ("gateway/skill-service/skills/secret:stream", tarfile.REGTYPE),
                           ("gateway/skill-service/skills/link", tarfile.SYMTYPE),
                           ("gateway/skill-service/app.py", tarfile.REGTYPE)):
            with self.subTest(name=name), tempfile.TemporaryDirectory(prefix="editorlm-snapshot-test-") as root:
                with self.assertRaises(DeploymentFailure):
                    extract_assets(make_archive([(name, kind, b"fixture")]), Path(root))
        with tempfile.TemporaryDirectory(prefix="editorlm-snapshot-test-") as root:
            with self.assertRaisesRegex(DeploymentFailure, "deployment_snapshot_duplicate"):
                extract_assets(make_archive([("package.json", tarfile.REGTYPE, b"{}")]*2), Path(root))

    def test_oversized_archive_is_rejected_before_reading_its_payload(self):
        member = tarfile.TarInfo("gateway/skill-service/law/huge.json")
        member.size = MAX_BYTES + 1
        stream = io.BytesIO(member.tobuf() + b"\0" * 1024)
        with tempfile.TemporaryDirectory(prefix="editorlm-snapshot-test-") as root:
            with self.assertRaisesRegex(DeploymentFailure, "deployment_snapshot_too_large"):
                extract_assets(stream, Path(root))

    def test_actual_git_snapshot_ignores_dirty_checkout_and_restores_nothing(self):
        with tempfile.TemporaryDirectory(prefix="editorlm-snapshot-git-test-") as directory:
            repository = Path(directory)
            environment = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                           "GIT_AUTHOR_NAME": "Synthetic", "GIT_COMMITTER_NAME": "Synthetic",
                           "GIT_AUTHOR_EMAIL": "fixture@example.invalid", "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}
            def git(*args):
                return subprocess.run(["git", *args], cwd=repository, env=environment, check=True, capture_output=True,
                                      text=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout.strip()
            git("init", "--quiet")
            for asset in ASSETS:
                path = repository / asset
                if path.suffix:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b'{"version":"1.0.0"}\n' if asset == "package.json" else b"fixture\n")
                else:
                    path.mkdir(parents=True, exist_ok=True)
                    (path / "fixture.md").write_bytes(b"original\n")
            git("add", ".")
            git("commit", "--quiet", "-m", "synthetic release")
            old = git("rev-parse", "HEAD")
            package = repository / "package.json"
            package.write_bytes(b'{"version":"2.0.0"}\n')
            git("add", "package.json")
            git("commit", "--quiet", "-m", "synthetic next release")
            package.write_bytes(b"dirty work must survive\n")
            status, head = git("status", "--porcelain"), git("rev-parse", "HEAD")
            with release_snapshot(repository, old) as snapshot:
                extracted = snapshot
                self.assertEqual((snapshot / "package.json").read_bytes(), b'{"version":"1.0.0"}\n')
                self.assertEqual((snapshot / "gateway/skill-service/skills/fixture.md").read_bytes(), b"original\n")
            self.assertFalse(extracted.exists())
            self.assertEqual(package.read_bytes(), b"dirty work must survive\n")
            self.assertEqual(git("status", "--porcelain"), status)
            self.assertEqual(git("rev-parse", "HEAD"), head)
            with self.assertRaises(DeploymentFailure):
                with release_snapshot(repository, "f" * 40):
                    self.fail("Missing commit")
            self.assertEqual(git("status", "--porcelain"), status)


if __name__ == "__main__":
    unittest.main()
