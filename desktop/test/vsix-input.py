import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
import unittest
import zipfile

spec=importlib.util.spec_from_file_location('vsix_input',Path(__file__).resolve().parents[1]/'vsix_input.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class SharedVsixTests(unittest.TestCase):
    def test_exact_bytes_and_version_are_required_and_paths_cannot_escape(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            for label,extra in [('valid',None),('escape','extension/../outside'),('duplicate','extension/package.json')]:
                file=root/(label+'.vsix')
                with zipfile.ZipFile(file,'w') as archive:
                    archive.writestr('extension/package.json',json.dumps(dict(publisher='editorlm',name='editorlm',version='2.7.1')))
                    archive.writestr('extension/out/src/extension.js','verified extension')
                    if extra:archive.writestr(extra,'bad')
                digest=hashlib.sha256(file.read_bytes()).hexdigest()
                if extra:
                    with self.assertRaises(ValueError):m.extract(file,digest,root/label,'2.7.1')
                else:
                    receipt=m.extract(file,digest,root/label,'2.7.1');self.assertEqual(receipt['vsixSha256'],digest)
                    self.assertEqual((root/label/'out/src/extension.js').read_text(),'verified extension')
                    with self.assertRaises(ValueError):m.extract(file,'0'*64,root/'wronghash','2.7.1')
                    with self.assertRaises(ValueError):m.extract(file,digest,root/'wrongversion','2.7.2')
            self.assertFalse((root/'outside').exists())

    def test_check_and_extract_reject_test_trees_and_relocated_native_probes(self):
        verifier = Path(__file__).resolve().parents[2] / "scripts/verify-vsix.py"
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            for extra in ("desktop/test/fixture", "test/a.ts", "out/test/a.js", "test-reports/run/report.json",
                          "native-update-probe.cjs", "out/src/native-update-probe.cjs",
                          "mac-hidden-test.request", "resources/MAC-HIDDEN-TEST.REQUEST"):
                with self.subTest(extra=extra):
                    sample = root / "fixture.zip"
                    with zipfile.ZipFile(sample, "w") as archive:
                        archive.writestr("extension/package.json", json.dumps(
                            dict(publisher="editorlm", name="editorlm", version="2.7.1")))
                        archive.writestr("extension/" + extra, "test")
                    result = subprocess.run([sys.executable, "-I", "-B", str(verifier), str(sample)],
                                            cwd=root, capture_output=True, text=True, timeout=15)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("development-only assets: extension/" + extra, result.stderr)
                    digest = hashlib.sha256(sample.read_bytes()).hexdigest()
                    with self.assertRaisesRegex(ValueError, "shared_vsix_test_members"):
                        m.extract(sample, digest, root / "payload", "2.7.1")
                    self.assertFalse((root / "payload").exists())

    def test_filter_preserves_runtime_dependencies_and_similar_names(self):
        allowed = ("out/src/extension.js", "resources/lib/test/entry.js", "out/test-data/example",
                   "resources/native-update-probe.cjs.map", "mac-hidden-test.requested")
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            sample = root / "fixture.zip"
            with zipfile.ZipFile(sample, "w") as archive:
                archive.writestr("extension/package.json", json.dumps(
                    dict(publisher="editorlm", name="editorlm", version="2.7.1")))
                for name in allowed:
                    archive.writestr("extension/" + name, "fixture")
            digest = hashlib.sha256(sample.read_bytes()).hexdigest()
            m.extract(sample, digest, root / "payload", "2.7.1")
            for name in allowed:
                self.assertEqual((root / "payload" / name).read_bytes(), b"fixture")


class DesktopViewerInputTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        import package_pilot
        cls.pilot = package_pilot
        cls.addClassCleanup(sys.path.pop, 0)

    def test_packaged_mcp_initializes_over_strict_utf8_pipes(self):
        version = json.loads((self.pilot.ROOT / "package.json").read_bytes())["version"]
        result = {"serverInfo": {"name": "editorlm", "version": version},
                  "instructions": "English / לשלוח דוח? בלי פרטים אישיים."}
        reply = {"jsonrpc": "2.0", "id": 1, "result": result}
        good = json.dumps(reply, ensure_ascii=False).encode("utf-8") + b"\n"
        # U+05DD contains 0x9d, which Windows' default cp1252 pipe cannot decode.
        self.assertIn(b"\xd7\x9d", good)
        with tempfile.TemporaryDirectory() as raw, patch("subprocess._text_encoding", return_value="cp1252"):
            root = Path(raw)
            server = root / "server.cjs"
            server.write_text("""const fs = require('node:fs');
const request = JSON.parse(fs.readFileSync(0, 'utf8'));
if (request.jsonrpc !== '2.0' || request.id !== 1 || request.method !== 'initialize') process.exit(2);
process.stdout.write(fs.readFileSync('reply'));
""", encoding="utf-8")

            def invoke(data):
                (root / "reply").write_bytes(data)
                return self.pilot.verify_mcp_initialize("node", server, root, version)

            self.assertEqual(invoke(good), result)
            for label, data, message in (
                ("encoding", good.replace(b"\xd7\x9d", b"\xff", 1), "invalid UTF-8"),
                ("broken", good[:-3], "invalid JSON"),
                ("extra", good + b"junk\n", "invalid JSON"),
                ("empty", b"", "invalid JSON"),
                ("wrong response", json.dumps({**reply, "id": 2}).encode(), "unexpected response"),
                ("server", good.replace(b'"editorlm"', b'"other"'), "unexpected response"),
                ("version", good.replace(version.encode(), b"0.0.0"), "unexpected response"),
                ("failure", json.dumps({**reply, "error": {}}).encode(), "unexpected response"),
            ):
                with self.subTest(label=label), self.assertRaisesRegex(RuntimeError, message):
                    invoke(data)

    def test_only_native_testing_can_add_the_probe_to_a_clean_access_tree(self):
        from build_gate import finish_access_gate
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            access = root / "access"
            (access / "nested").mkdir(parents=True)
            gate = access / "gate.cjs"
            config = root / "configuration.json"
            original = b"// production"
            gate.write_bytes(original)
            (access / "native-update-probe.cjs.map").write_bytes(b"fixture")
            finish_access_gate(access, config, native_test=False)
            self.assertEqual(gate.read_bytes(), original)
            self.assertFalse((access / "native-update-probe.cjs").exists())
            for name in ("native-update-probe.cjs", "nested/MAC-HIDDEN-TEST.REQUEST"):
                (access / name).write_bytes(b"fixture")
                with self.assertRaisesRegex(ValueError, "test-only"):
                    finish_access_gate(access, config, native_test=False)
                (access / name).unlink()
            gate.write_text('require("./native-update-probe.cjs")', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "test-only"):
                finish_access_gate(access, config, native_test=False)
            gate.write_bytes(original)
            finish_access_gate(access, config, native_test=True)
            probe = "native-update-probe.cjs"
            self.assertEqual((access / probe).read_bytes(), Path(__file__).with_name(probe).read_bytes())
            self.assertIn('require("./native-update-probe.cjs").install(' + json.dumps(str(root.resolve())) + ');',
                          gate.read_text(encoding="utf-8"))

    def test_pins_match_maintained_versions_and_reject_ambiguous_or_stale_inputs(self):
        pilot = self.pilot
        for kind in ("office-viewer", "rtf-editor"):
            name, sha = pilot.viewer_input(kind)
            self.assertRegex(sha, r"^[a-f0-9]{64}$")
            self.assertEqual(pilot.VIEWERS[kind + "/" + name], sha)
            with patch.dict(pilot.VIEWERS, {kind + "/old.vsix": sha}):
                with self.assertRaisesRegex(ValueError, "viewer pin"):
                    pilot.viewer_input(kind)
            with patch.dict(pilot.VIEWERS, {kind + "/old.vsix": sha}, clear=True):
                with self.assertRaisesRegex(ValueError, "viewer pin"):
                    pilot.viewer_input(kind)

    def test_old_archive_and_wrong_hash_do_not_change_the_stock_editor(self):
        pilot = self.pilot
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            folder = root / "assets/office-viewer"
            folder.mkdir(parents=True)
            old = folder / "editorlm-office-0.86.5.vsix"
            old.write_bytes(b"superseded")
            base = root / "extensions/markdown-language-features/dist/extension.js"
            base.parent.mkdir(parents=True)
            base.write_bytes(b"stock")
            with self.assertRaises(FileNotFoundError):
                pilot.add_viewers(root / "extensions", root / "assets")
            current, _ = pilot.viewer_input("office-viewer")
            (folder / current).write_bytes(old.read_bytes())
            with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                pilot.add_viewers(root / "extensions", root / "assets")
            self.assertEqual(base.read_bytes(), b"stock")
            self.assertEqual(old.read_bytes(), b"superseded")


if __name__=='__main__':unittest.main()
