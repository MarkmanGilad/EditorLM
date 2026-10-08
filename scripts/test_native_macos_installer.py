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
        receipt = json.loads(next(output.parent.glob("*.json")).read_text(encoding="utf-8"))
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
        shutil.copy2(repository / 'installer/THIRD_PARTY_INSTALLERS.txt', fixture / 'installer/THIRD_PARTY_INSTALLERS.txt')
        package_bytes = b'private bundled installer fixture'
        package_directory = fixture / 'release/third-party'
        package_directory.mkdir(parents=True)
        (package_directory / 'fixture.dmg').write_bytes(package_bytes)
        (fixture / 'installer/third-party-manifest.json').write_text(json.dumps({'schemaVersion':1,'packages':[{
            'name':'fixture.dmg','path':'fixture.dmg','platforms':['macos'],
            'sha256':hashlib.sha256(package_bytes).hexdigest()}]}), encoding='utf-8')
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
            ("copilot-rtl", "editorlm-copilot-rtl-2.3.9.vsix", b"rtl fixture"),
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
        self.assertEqual((self.root / 'unpacked/third-party/fixture.dmg').read_bytes(), package_bytes)
        (package_directory / 'fixture.dmg').write_bytes(b'corrupt bytes')
        rejected = subprocess.run([sys.executable, str(repository / 'scripts/build-macos-installer.py'),
            '--version','9.8.7','--repository-root',str(fixture)], capture_output=True)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn(b'Missing or invalid bundled installer', rejected.stderr)
        command = (self.root / "unpacked/Install EditorLM.command").read_text(encoding="utf-8")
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
        receipt = json.loads(next(output.parent.glob("*.json")).read_text(encoding="utf-8"))
        self.assertTrue(receipt["signed"] and receipt["notarized"])
        self.assertFalse(receipt["nativeInstallationTested"])


class OptionalLibreOfficeTests(unittest.TestCase):
    def test_automatic_renderer_failure_success_and_retry_clear_warning(self):
        import subprocess
        import os
        repository = Path(__file__).resolve().parent.parent
        source = (repository / "installer/macos/Install-EditorLM.command").read_text(encoding="utf-8")
        download = source[source.index("install_libreoffice_renderer() ("):source.index("install_pandoc_runtime()")]
        wrapper = source[source.index("prepare_optional_libreoffice() {"):source.index('\necho "Step 6')]
        # Exercise the actual worker functions, replacing only native system boundaries.
        download = download.replace("/usr/bin/curl", "fake_curl").replace("/usr/bin/hdiutil", "fake_hdiutil")
        download = download.replace("/usr/bin/shasum", "fake_hash").replace("/usr/bin/codesign", "fake_codesign")
        download = download.replace("/usr/bin/osascript", "fake_notice")
        self.assertNotIn("/usr/bin/osascript", wrapper)
        bash = Path("C:/Program Files/Git/bin/bash.exe") if os.name == "nt" else Path("/bin/bash")
        for scenario in ("download-failure", "bad-hash", "bad-signature", "admin-denied", "success", "existing", "bundled-success", "bundled-bad-hash"):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as directory:
                root = Path(directory).as_posix()
                if os.name == "nt":
                    root = "/" + root[0].lower() + root[2:]
                program = f"""set -euo pipefail
APP_SUPPORT_ROOT='{root}'
SCRIPT_DIR="$APP_SUPPORT_ROOT"
TEMP_ROOT="$APP_SUPPORT_ROOT/temp"
LIBREOFFICE_APP="$APP_SUPPORT_ROOT/LibreOffice.app"
LIBREOFFICE_VERSION=26.8.0
LIBREOFFICE_WARNING_PATH="$APP_SUPPORT_ROOT/state/libreoffice-unavailable.txt"
scenario='{scenario}'
mkdir -p "$TEMP_ROOT" "$APP_SUPPORT_ROOT/state"
echo 'previous warning' > "$LIBREOFFICE_WARNING_PATH"
fake_notice() {{ :; }}
fake_curl() {{ [[ "$scenario" != download-failure && "$scenario" != bundled-* ]]; }}
fake_hash() {{ if [[ "$scenario" == bad-hash || "$scenario" == bundled-bad-hash ]]; then echo bad; elif [[ "$(uname -m)" == arm64 ]]; then echo 8858D8058DA4F862F47559486814E65EFC27294DA67C5E4BB56B006B1EE59F89; else echo 2DCBCE4894E01BC1ECD594658E2CBDA70FF7BFCD0B310F35D38887797172D09E; fi; }}
fake_hdiutil() {{ if [[ "$1" == attach ]]; then mkdir -p "$TEMP_ROOT/libreoffice-mount/LibreOffice.app"; fi; }}
fake_codesign() {{ [[ "$scenario" != bad-signature ]]; }}
run_as_administrator() {{ [[ "$scenario" != admin-denied ]] || return 1; mkdir -p "$LIBREOFFICE_APP/Contents/MacOS"; printf '#!/bin/sh\\nexit 0\\n' > "$LIBREOFFICE_APP/Contents/MacOS/soffice"; chmod +x "$LIBREOFFICE_APP/Contents/MacOS/soffice"; }}
if [[ "$scenario" == existing ]]; then run_as_administrator; fi
if [[ "$scenario" == bundled-* ]]; then mkdir -p "$SCRIPT_DIR/third-party"; touch "$SCRIPT_DIR/third-party/mac-arm64.dmg" "$SCRIPT_DIR/third-party/mac-x64.dmg"; fi
{download}
{wrapper}
echo REACHED_NEXT_STEP
if [[ -f "$LIBREOFFICE_WARNING_PATH" ]]; then echo WARNING_RETAINED; else echo NO_WARNING; fi
"""
                result = subprocess.run([str(bash)], input=program, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
                self.assertIn("REACHED_NEXT_STEP", result.stdout)
                self.assertIn("NO_WARNING" if scenario in ("success", "existing", "bundled-success") else "WARNING_RETAINED", result.stdout)
                if scenario not in ("success", "existing", "bundled-success"):
                    self.assertIn("EDITORLM_WARNING:", result.stdout)

    def test_app_management_permission_retries_or_stops_with_actionable_status(self):
        import os
        import subprocess
        repository = Path(__file__).resolve().parent.parent
        source = (repository / "installer/macos/Install-EditorLM.command").read_text(encoding="utf-8")
        function = source[source.index("ensure_app_management_permission() {"):source.index("verify_vscode_signature() {")]
        function = function.replace("/usr/bin/defaults", "fake_defaults").replace("/usr/bin/osascript", "fake_dialog").replace("/usr/bin/open", "fake_settings")
        bash = "C:/Program Files/Git/bin/bash.exe" if os.name == "nt" else "/bin/bash"
        for scenario in ("allowed", "retry", "cancel", "other-error", "hebrew-cancel"):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as directory:
                root = Path(directory).as_posix()
                if os.name == "nt": root = "/" + root[0].lower() + root[2:]
                program = f"""set -euo pipefail
root='{root}'
scenario='{scenario}'
fake_node() {{ cat >/dev/null; if [[ "$scenario" == allowed || -f "$root/granted" ]]; then return 0; elif [[ "$scenario" == other-error ]]; then return 1; else return 77; fi; }}
fake_defaults() {{ if [[ "$scenario" == hebrew-cancel ]]; then echo '(he-IL)'; else echo '(en-US)'; fi; }}
fake_settings() {{ echo settings >> "$root/events"; }}
fake_dialog() {{ echo dialog >> "$root/events"; if [[ "$scenario" == retry ]]; then touch "$root/granted"; echo Retry; else echo Cancel; fi; }}
{function}
status=0
ensure_app_management_permission fixture fake_node || status=$?
echo STATUS:$status
"""
                result = subprocess.run([bash], input=program, capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(result.returncode, 0, result.stderr)
                expected = 0 if scenario in ("allowed", "retry") else 1 if scenario == "other-error" else 77
                self.assertIn(f"STATUS:{expected}", result.stdout)
                events = Path(directory) / "events"
                if scenario in ("allowed", "other-error"):
                    self.assertFalse(events.exists())
                else:
                    self.assertEqual(events.read_text(encoding="utf-8").splitlines(), ["settings", "dialog"])
                    self.assertIn("EDITORLM_WAITING:", result.stdout)
                    if scenario == "hebrew-cancel": self.assertIn("ניהול יישומים", result.stdout)
                    else: self.assertIn("App Management", result.stdout)

    def test_approval_script_passes_explicit_submission_and_keychain_without_shell(self):
        spec = importlib.util.spec_from_file_location("approve", Path(__file__).resolve().parent.parent / "installer/macos/approve-macos-installer.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "EditorLM-Setup-9.8.7-macOS.zip"
            bundle.write_bytes(b"fixture")
            args = argparse.Namespace(bundle=bundle, signer="A Name (TEAM)", keychain_profile="private profile", output_dir=None)
            command = module.command(args)
            self.assertIn("--notarize", command)
            self.assertEqual(command[command.index("--app-identity") + 1], "Developer ID Application: A Name (TEAM)")
            self.assertEqual(command[command.index("--keychain-profile") + 1], "private profile")
            self.assertEqual(command[command.index("--output-dir") + 1], str(bundle.parent / "EditorLM-9.8.7-signed"))
            args.bundle = bundle.parent / "wrong.zip"
            with self.assertRaises(ValueError):
                module.command(args)

    def test_approval_upload_resumes_with_matching_pkg_and_adds_receipt(self):
        spec = importlib.util.spec_from_file_location("approve", Path(__file__).resolve().parent.parent / "installer/macos/approve-macos-installer.py")
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); package = root / "EditorLM-Setup-9.8.7.pkg"; package.write_bytes(b"approved")
            receipt = root / "EditorLM-Setup-9.8.7.verification.json"
            data = {"version":"9.8.7", "signed":True, "notarized":True, "packageSha256":hashlib.sha256(b"approved").hexdigest(), "sharedVsixSha256":"a"*64}
            receipt.write_text(json.dumps(data), encoding="utf-8")
            remote = [{"name":"editorlm-9.8.7.vsix","digest":"sha256:"+"a"*64}, {"name":package.name,"digest":"sha256:"+data["packageSha256"],"size":8}]
            calls = []
            def fake_run(args, **kwargs):
                calls.append(args)
                if args[2] == "upload":
                    file = Path(args[4]); remote.append({"name":file.name,"digest":"sha256:"+hashlib.sha256(file.read_bytes()).hexdigest(),"size":file.stat().st_size})
                return argparse.Namespace(stdout=json.dumps({"assets":remote,"isDraft":False}))
            with patch.object(module.subprocess, "run", side_effect=fake_run): module.upload(root,"9.8.7")
            uploaded = [args[4] for args in calls if args[2] == "upload"]
            self.assertEqual(uploaded, [str(receipt)])
            data["notarized"] = False; receipt.write_text(json.dumps(data))
            with patch.object(module.subprocess,"run") as run, self.assertRaises(ValueError): module.upload(root,"9.8.7")
            run.assert_not_called()
            data["notarized"] = True; receipt.write_text(json.dumps(data)); package.write_bytes(b"changed")
            with patch.object(module.subprocess,"run") as run, self.assertRaises(ValueError): module.upload(root,"9.8.7")
            run.assert_not_called()



if __name__ == "__main__":
    unittest.main()
