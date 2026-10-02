"""Exercise native packaging boundaries with local fixtures, never run installers."""
import argparse
import hashlib
import importlib.util
import io
import json
import plistlib
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

spec = importlib.util.spec_from_file_location("native_builder", Path(__file__).with_name("build-native-macos-installer.py"))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class NativeBuilderTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="editorlm native fixtures ")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.bundle = self.root / "EditorLM-Setup-9.8.7-macOS.zip"
        data = io.BytesIO()
        with ZipFile(data, "w") as vsix:
            vsix.writestr("extension/package.json", json.dumps({"version": "9.8.7"}))
        self.vsix = data.getvalue()
        self.files = {"editorlm-9.8.7.vsix": self.vsix,
                      "Install EditorLM.command": b"#!/bin/bash\n",
                      "EditorLM-Admin.applescript": b"on run argv\nend run\n",
                      "EditorLM-Consent.js": b"consent",
                      "native/EditorLMSetup.swift": b"import AppKit\n",
                      "native/postinstall": b"#!/bin/bash\nexit 0\n"}
        self.write_bundle()
        self.calls = []
        self.package_root = None

    def write_bundle(self, extra=None):
        with ZipFile(self.bundle, "w") as archive:
            for name, data in self.files.items():
                archive.writestr(f"EditorLM-Setup-9.8.7-macOS/{name}", data)
            if extra:
                archive.writestr(*extra)

    def args(self, **changes):
        values = dict(bundle=self.bundle, output_dir=self.root / "output", unsigned=True,
                      app_identity=None, installer_identity=None, notarize=False, keychain_profile=None)
        values.update(changes)
        return argparse.Namespace(**values)

    def fake_run(self, *args):
        self.calls.append(tuple(map(str, args)))
        tool = Path(args[0]).name
        if tool == "lipo":
            Path(args[-1]).write_bytes(b"universal-native-fixture")
        elif tool == "pkgbuild" and "--analyze" in args:
            self.package_root = Path(args[args.index("--root") + 1])
            Path(args[-1]).write_bytes(plistlib.dumps([{"BundleIsRelocatable": True}]))
        elif tool == "productbuild":
            resources = Path(args[args.index("--resources") + 1])
            self.assertEqual({p.name for p in resources.iterdir()}, {"Welcome.html", "Conclusion.html"})
            import xml.etree.ElementTree as ET
            distribution = ET.parse(args[args.index("--distribution") + 1])
            self.assertEqual(distribution.find("volume-check/allowed-os-versions/os-version").get("min"), "13.0")
            Path(args[-1]).write_bytes(b"native-pkg-fixture")
        elif tool == "pkgutil" and "--expand-full" in args:
            shutil.copytree(self.package_root, Path(args[-1]) / "Payload")

    def test_bundle_keeps_exact_vsix_and_rejects_path_escape(self):
        target = self.root / "valid"
        version, vsix = builder.unpack_bundle(self.bundle, target)
        self.assertEqual(version, "9.8.7")
        self.assertEqual(vsix, self.vsix)
        self.write_bundle(("EditorLM-Setup-9.8.7-macOS/../escape", b"bad"))
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            builder.unpack_bundle(self.bundle, self.root / "invalid")
        self.assertFalse((self.root / "escape").exists())

    def test_rejects_symlink_and_mismatched_version(self):
        info = ZipInfo("EditorLM-Setup-9.8.7-macOS/link")
        info.external_attr = 0o120777 << 16
        self.write_bundle((info, b"/tmp/elsewhere"))
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            builder.unpack_bundle(self.bundle, self.root / "symlink")
        data = io.BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("extension/package.json", '{"version":"1.0.0"}')
        self.files["editorlm-9.8.7.vsix"] = data.getvalue()
        self.write_bundle()
        with self.assertRaisesRegex(ValueError, "versions differ"):
            builder.unpack_bundle(self.bundle, self.root / "wrong-version")

    def test_unsigned_build_is_explicit_and_never_submits(self):
        with patch.object(builder.platform, "system", return_value="Darwin"), patch.object(builder, "run", side_effect=self.fake_run):
            output = builder.build(self.args())
        self.assertTrue(output.is_file())
        receipt = json.loads(next(output.parent.glob("*.json")).read_text())
        self.assertFalse(receipt["signed"])
        self.assertFalse(receipt["notarized"])
        self.assertFalse(receipt["nativeInstallationTested"])
        self.assertEqual(receipt["sharedVsixSha256"], hashlib.sha256(self.vsix).hexdigest())
        self.assertFalse(any("notarytool" in call or "codesign" in call[0] for call in self.calls))
        compile_calls = [call for call in self.calls if "swiftc" in call]
        self.assertEqual(len(compile_calls), 2)
        self.assertTrue(any("arm64-apple-macosx13.0" in call for call in compile_calls))
        self.assertTrue(any("x86_64-apple-macosx13.0" in call for call in compile_calls))

    def test_cross_platform_bundle_contains_native_build_inputs(self):
        repository = Path(__file__).resolve().parent.parent
        fixture = self.root / "repository"
        shutil.copytree(repository / "installer/macos", fixture / "installer/macos")
        for name in ("install-node-runtime.py", "node-runtime-manifest.json", "python-requirements-runtime.txt", "prepare-print.cjs", "prepare-print-vsix.py", "verify-installed-vsix.py"):
            shutil.copy2(repository / "installer" / name, fixture / "installer" / name)
        shutil.copytree(repository / "vendor/copilot-rtl", fixture / "vendor/copilot-rtl")
        (fixture / "scripts").mkdir()
        shutil.copy2(repository / "scripts/build-native-macos-installer.py", fixture / "scripts/build-native-macos-installer.py")
        for folder, name, data in [
            ("candidates", "editorlm-9.8.7.vsix", self.vsix),
            ("rtf-editor", "editorlm-rtf-3.3.8.vsix", b"rtf fixture"),
            ("office-viewer", "editorlm-office-0.86.5.vsix", b"office fixture"),
            ("email-reader", "editorlm-email-0.2.7.vsix", b"email fixture"),
            ("copilot-rtl", "editorlm-copilot-rtl-2.3.3.vsix", b"rtl fixture"),
        ]:
            directory = fixture / "release" / folder
            directory.mkdir(parents=True, exist_ok=True)
            (directory / name).write_bytes(data)
        import subprocess
        import sys
        subprocess.run([sys.executable, str(repository / "scripts/build-macos-installer.py"),
                        "--version", "9.8.7", "--repository-root", str(fixture)], check=True, capture_output=True)
        archive = fixture / "release/candidates/EditorLM-Setup-9.8.7-macOS.zip"
        subprocess.run([sys.executable, str(repository / "scripts/verify-macos-installer.py"),
                        str(fixture / "release/candidates/editorlm-9.8.7.vsix"), str(archive)], check=True, capture_output=True)
        builder.unpack_bundle(archive, self.root / "unpacked")
        command = (self.root / "unpacked/Install EditorLM.command").read_text()
        self.assertIn("editorlm-rtf-3.3.8.vsix", command)
        self.assertIn("editorlm-email-0.2.7.vsix", command)
        self.assertNotIn("/usr/bin/sudo", command)
        self.assertIn('osascript "$SCRIPT_DIR/EditorLM-Admin.applescript" "$@"', command)

    def test_unsigned_cannot_notarize_and_non_mac_cannot_build(self):
        with patch.object(builder.platform, "system", return_value="Windows"):
            with self.assertRaisesRegex(SystemExit, "require macOS"):
                builder.build(self.args())
        with patch.object(builder.platform, "system", return_value="Darwin"):
            with self.assertRaisesRegex(SystemExit, "Notarization requires"):
                builder.build(self.args(notarize=True))
            with self.assertRaisesRegex(SystemExit, "both Developer ID"):
                builder.build(self.args(unsigned=False))
        self.assertFalse((self.root / "output").exists())

    def test_signed_submission_requires_accepted_status_before_copy(self):
        settings = self.args(unsigned=False, app_identity="Developer ID Application: Test (TEAM)",
                             installer_identity="Developer ID Installer: Test (TEAM)",
                             notarize=True, keychain_profile="local-keychain-profile")
        response = argparse.Namespace(stdout='{"status":"Invalid","id":"fixture"}')
        with patch.object(builder.platform, "system", return_value="Darwin"), \
                patch.object(builder, "run", side_effect=self.fake_run), \
                patch.object(builder.subprocess, "run", return_value=response):
            with self.assertRaisesRegex(RuntimeError, "did not accept"):
                builder.build(settings)
        self.assertFalse(list(settings.output_dir.glob("*.pkg")))
        self.assertFalse(any("stapler" in call for call in self.calls))
        self.calls.clear()
        response.stdout = '{"status":"Accepted","id":"fixture"}'
        with patch.object(builder.platform, "system", return_value="Darwin"), \
                patch.object(builder, "run", side_effect=self.fake_run), \
                patch.object(builder.subprocess, "run", return_value=response) as submit:
            output = builder.build(settings)
        self.assertTrue(output.exists())
        self.assertIn("--keychain-profile", submit.call_args.args[0])
        self.assertTrue(any("stapler" in call and "validate" in call for call in self.calls))
        self.assertTrue(any(Path(call[0]).name == "spctl" for call in self.calls))
        receipt = json.loads(next(output.parent.glob("*.json")).read_text())
        self.assertTrue(receipt["signed"] and receipt["notarized"])
        self.assertFalse(receipt["nativeInstallationTested"])


if __name__ == "__main__":
    unittest.main()
