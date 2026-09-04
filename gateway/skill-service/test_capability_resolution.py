import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from capability_resolution import resolve_releases
from capability_assets import open_release_asset
from test_capability_store import fixture


def row(identity="medical.il-disability", version="1.0.0", **changes):
    value = fixture()
    payload = json.loads(base64.b64decode(value["signed_envelope"]["payloadBase64"]))
    payload.update(id=identity, version=version, **changes)
    data = json.dumps(payload).encode()
    value.update(capability_id=identity, version=version)
    value["signed_envelope"].update(payloadBase64=base64.b64encode(data).decode(), sha256=hashlib.sha256(data).hexdigest())
    return value


class ResolutionTests(unittest.TestCase):
    def test_latest_compatible_version_and_exact_dependencies(self):
        rows = [row("package.a", dependencies=[{"id": "package.b", "version": "1.0.0"}]), row("package.b"), row("package.a", "2.0.0", minimumClientVersion="2.0.0")]
        result = resolve_releases(rows, [{"id": "package.a"}], "1.4.0", "win32", "x64")
        self.assertEqual([item["id"] for item in result["releases"]], ["package.b", "package.a"])
        self.assertEqual(result["totalBytes"], 0)

    def test_cycle_missing_conflict_and_platform(self):
        a = row("package.a", dependencies=[{"id": "package.b", "version": "1.0.0"}])
        b = row("package.b", dependencies=[{"id": "package.a", "version": "1.0.0"}])
        with self.assertRaisesRegex(ValueError, "cycle"):
            resolve_releases([a, b], [{"id": "package.a"}], "1.4.0", "win32", "x64")
        with self.assertRaisesRegex(ValueError, "missing"):
            resolve_releases([a], [{"id": "package.a"}], "1.4.0", "win32", "x64")
        with self.assertRaisesRegex(ValueError, "conflict"):
            resolve_releases([a, row("package.b"), row("package.b", "2.0.0")], [{"id": "package.a"}, {"id": "package.b", "version": "2.0.0"}], "1.4.0", "win32", "x64")
        with self.assertRaisesRegex(ValueError, "incompatible"):
            resolve_releases([row()], [{"id": "medical.il-disability", "version": "1.0.0"}], "1.4.0", "darwin", "arm64")

    def test_download_plan_contains_only_declared_assets(self):
        asset = {"path": "law/test.json", "size": 2, "sha256": hashlib.sha256(b"{}").hexdigest()}
        result = resolve_releases([row(assets=[asset])], [{"id": "medical.il-disability"}], "1.4.0", "win32", "x64")
        self.assertEqual(result["totalBytes"], 2)
        self.assertEqual(result["downloads"][0]["relativeUrl"], "/v1/capabilities/assets/medical.il-disability/1.0.0/law/test.json")
        with self.assertRaisesRegex(ValueError, "path_invalid"):
            resolve_releases([row(assets=[{**asset, "path": "../secret"}])], [{"id": "medical.il-disability"}], "1.4.0", "win32", "x64")

    def test_open_asset_verifies_size_hash_and_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "package.a" / "1.0.0" / "law.json"
            target.parent.mkdir(parents=True)
            target.write_bytes(b"{}")
            asset = {"path": "law.json", "size": 2, "sha256": hashlib.sha256(b"{}").hexdigest()}
            with open_release_asset(root, "package.a", "1.0.0", asset) as handle:
                self.assertEqual(handle.read(), b"{}")
            for changes in [{"size": 3}, {"sha256": "0" * 64}, {"path": "../law.json"}]:
                with self.assertRaises(ValueError):
                    open_release_asset(root, "package.a", "1.0.0", {**asset, **changes})
