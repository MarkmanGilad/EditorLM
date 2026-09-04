"""Offline bootstrap tests: no downloaded executable is run."""
import hashlib
import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("node_bootstrap", Path(__file__).with_name("install-node-runtime.py"))
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)


def zip_bytes(license_bytes=b"Node license"):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as bundle:
        bundle.writestr("node/node.exe", b"fake executable")
        if license_bytes is not None:
            bundle.writestr("node/LICENSE", license_bytes)
    return output.getvalue()


class NodeRuntimeTests(unittest.TestCase):
    def test_zip_requires_license(self):
        with self.assertRaises(ValueError):
            bootstrap.archive_files(zip_bytes(None), "win32", "node/node.exe")

    def test_zip_reads_only_selected_members(self):
        self.assertEqual(bootstrap.archive_files(zip_bytes(), "win32", "node/node.exe"),
                         [b"fake executable", b"Node license"])

    def test_tar_rejects_symlink_executable(self):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w:gz") as bundle:
            info = tarfile.TarInfo("node/bin/node")
            info.type = tarfile.SYMTYPE
            info.linkname = "/usr/bin/node"
            bundle.addfile(info)
        with self.assertRaises(ValueError):
            bootstrap.archive_files(output.getvalue(), "darwin", "node/bin/node")

    def test_install_commits_license_and_reuses_verified_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = zip_bytes()
            url = "https://nodejs.org/dist/v24.20.0/test.zip"
            manifest = root / "manifest.json"
            manifest.write_text(json.dumps({"schemaVersion": 1, "releases": [{
                "os": "win32", "arch": "x64", "version": "24.20.0", "url": url,
                "sha256": hashlib.sha256(archive).hexdigest(), "executableMember": "node/node.exe",
            }]}))
            response = io.BytesIO(archive)
            response.geturl = lambda: url
            with patch.object(bootstrap.platform, "system", return_value="Windows"), \
                 patch.object(bootstrap.platform, "machine", return_value="AMD64"), \
                 patch.object(bootstrap.urllib.request, "urlopen", return_value=response) as download, \
                 patch.object(bootstrap.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout="24.20.0")) as probe:
                runtime = root / "runtime"
                bootstrap.install(manifest, runtime)
                bootstrap.install(manifest, runtime)
                self.assertEqual(download.call_count, 1)
                self.assertEqual(probe.call_count, 1)
                self.assertEqual((runtime / "node-LICENSE").read_bytes(), b"Node license")
                receipt = json.loads((runtime / "node-receipt.json").read_text())
                self.assertEqual(receipt["licenseSha256"], hashlib.sha256(b"Node license").hexdigest())

    def test_atomic_receipt_failure_preserves_previous_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "receipt.json"
            target.write_bytes(b"before")
            with patch.object(bootstrap.os, "replace", side_effect=PermissionError), self.assertRaises(PermissionError):
                bootstrap.atomic_write(target, b"after")
            self.assertEqual(target.read_bytes(), b"before")
            self.assertEqual(list(Path(directory).iterdir()), [target])


if __name__ == "__main__":
    unittest.main()
