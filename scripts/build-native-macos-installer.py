"""Build a native Mac setup app/PKG from the matched cross-platform release bundle.

Run on macOS with Xcode command-line tools. No dependency installation occurs.
Signing and Apple submission require explicit flags; credentials stay in Keychain.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import plistlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def run(*args: str) -> None:
    subprocess.run(list(map(str, args)), check=True)


def unpack_bundle(bundle: Path, destination: Path) -> tuple[str, bytes]:
    with ZipFile(bundle) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise ValueError("Duplicate archive entries")
        match = re.fullmatch(r"EditorLM-Setup-(\d+\.\d+\.\d+)-macOS.zip", bundle.name)
        if not match:
            raise ValueError("Expected a versioned EditorLM macOS bundle")
        version = match[1]
        prefix = f"EditorLM-Setup-{version}-macOS/"
        for info in archive.infolist():
            name = PurePosixPath(info.filename)
            if (not info.filename.startswith(prefix) or name.is_absolute()
                    or ".." in name.parts or "\\" in info.filename
                    or ((info.external_attr >> 16) & 0o170000) not in (0, 0o100000, 0o040000)):
                raise ValueError("Unsafe bundle entry")
            relative = PurePosixPath(info.filename[len(prefix):])
            target = destination.joinpath(*relative.parts)
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.read(info))
        vsix = (destination / f"editorlm-{version}.vsix").read_bytes()
        with ZipFile(io.BytesIO(vsix)) as extension:
            if json.loads(extension.read("extension/package.json"))["version"] != version:
                raise ValueError("Bundle and shared VSIX versions differ")
        for required in ("Install EditorLM.command", "EditorLM-Admin.applescript",
                         "EditorLM-Consent.js", "native/EditorLMSetup.swift", "native/postinstall"):
            if not (destination / required).is_file():
                raise ValueError(f"Missing {required}")
        return version, vsix


def build(args: argparse.Namespace) -> Path:
    if platform.system() != "Darwin":
        raise SystemExit("Native PKG construction and signing require macOS. No files were built.")
    if not args.unsigned and not (args.app_identity and args.installer_identity):
        raise SystemExit("Provide both Developer ID identities, or --unsigned for local testing only.")
    if args.notarize and (args.unsigned or not args.keychain_profile):
        raise SystemExit("Notarization requires signing and a notarytool Keychain profile.")
    for name, prefix in ((args.app_identity, "Developer ID Application:"),
                         (args.installer_identity, "Developer ID Installer:")):
        if name and not name.startswith(prefix):
            raise SystemExit(f"Expected a {prefix} identity")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="editorlm-native-") as temporary:
        work = Path(temporary)
        payload = work / "payload"
        payload.mkdir()
        version, vsix = unpack_bundle(args.bundle.resolve(), payload)
        package_name = f"EditorLM-Setup-{version}.pkg"
        destination = args.output_dir / package_name
        if destination.exists():
            raise SystemExit(f"Refusing to overwrite an existing package: {destination}")
        native = payload / "native"
        root = work / "root"
        app = root / "Applications/EditorLM Setup.app"
        contents = app / "Contents"
        executable = contents / "MacOS/EditorLMSetup"
        executable.parent.mkdir(parents=True)
        resources = contents / "Resources"
        resources.mkdir()
        for arch in ("arm64", "x86_64"):
            run("/usr/bin/xcrun", "swiftc", "-O", "-swift-version", "5", "-target", f"{arch}-apple-macosx13.0",
                "-framework", "AppKit", str(native / "EditorLMSetup.swift"), "-o", str(work / arch))
        run("/usr/bin/lipo", "-create", str(work / "arm64"), str(work / "x86_64"), "-output", str(executable))
        executable.chmod(0o755)
        run(str(executable), "--self-test")
        scripts = work / "scripts"
        scripts.mkdir()
        shutil.copy2(native / "postinstall", scripts / "postinstall")
        (scripts / "postinstall").chmod(0o755)
        shutil.rmtree(native)  # Internal build sources do not ship inside the installed app.
        shutil.copytree(payload, resources / "payload")
        (resources / "payload/Install EditorLM.command").chmod(0o755)
        plist = {"CFBundleIdentifier": "com.editorlm.setup", "CFBundleName": "EditorLM Setup",
                 "CFBundleExecutable": "EditorLMSetup", "CFBundlePackageType": "APPL",
                 "CFBundleShortVersionString": version, "CFBundleVersion": version,
                 "LSMinimumSystemVersion": "13.0", "NSHighResolutionCapable": True,
                 "LSMultipleInstancesProhibited": True}
        (contents / "Info.plist").write_bytes(plistlib.dumps(plist))
        if not args.unsigned:
            run("/usr/bin/codesign", "--force", "--options", "runtime", "--timestamp",
                "--sign", args.app_identity, str(app))
            run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(app))
        components = work / "components.plist"
        run("/usr/bin/pkgbuild", "--analyze", "--root", str(root), str(components))
        configuration = plistlib.loads(components.read_bytes())
        for item in configuration:
            item["BundleIsRelocatable"] = False
        components.write_bytes(plistlib.dumps(configuration))
        component = work / "EditorLM-component.pkg"
        run("/usr/bin/pkgbuild", "--root", str(root), "--install-location", "/",
            "--identifier", "com.editorlm.setup", "--version", version,
            "--component-plist", str(components), "--scripts", str(scripts), str(component))
        package_resources = work / "package-resources"
        package_resources.mkdir()
        distribution = work / "Distribution.xml"
        distribution.write_text(f'''<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>EditorLM</title>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <volume-check script="true"><allowed-os-versions><os-version min="13.0"/></allowed-os-versions></volume-check>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <welcome file="Welcome.html" mime-type="text/html"/>
  <conclusion file="Conclusion.html" mime-type="text/html"/>
  <choices-outline><line choice="default"/></choices-outline>
  <choice id="default" visible="false"><pkg-ref id="com.editorlm.setup"/></choice>
  <pkg-ref id="com.editorlm.setup" version="{version}" onConclusion="none">EditorLM-component.pkg</pkg-ref>
</installer-gui-script>''', encoding="utf-8")
        (package_resources / "Welcome.html").write_text("<html><body><h1>Welcome to EditorLM</h1><p>This wizard installs EditorLM Setup. A progress window will then guide you through downloading and setting up the document tools. An internet connection is required.</p></body></html>", encoding="utf-8")
        (package_resources / "Conclusion.html").write_text("<html><body><h1>Continue in EditorLM Setup</h1><p>The setup window will open automatically. Click Install there and follow its progress. If it did not open, open EditorLM Setup from Applications.</p><p>EditorLM is ready only when that window reports installation completed.</p></body></html>", encoding="utf-8")
        package = work / package_name
        command = ["/usr/bin/productbuild", "--distribution", str(distribution),
                   "--resources", str(package_resources), "--package-path", str(work)]
        if not args.unsigned:
            command += ["--sign", args.installer_identity, "--timestamp"]
        run(*command, str(package))
        # Check the actual PKG payload, not only the input archive or build directory.
        expanded = work / "expanded"
        run("/usr/sbin/pkgutil", "--expand-full", str(package), str(expanded))
        copies = list(expanded.rglob(f"editorlm-{version}.vsix"))
        if len(copies) != 1 or copies[0].read_bytes() != vsix:
            raise ValueError("Native package does not contain the exact shared VSIX")
        if not args.unsigned:
            apps = list(expanded.rglob("EditorLM Setup.app"))
            if len(apps) != 1:
                raise ValueError("Expected exactly one setup app in the package")
            run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(apps[0]))
            run("/usr/sbin/pkgutil", "--check-signature", str(package))
        if args.notarize:
            result = subprocess.run(["/usr/bin/xcrun", "notarytool", "submit", str(package),
                                     "--keychain-profile", args.keychain_profile, "--wait", "--output-format", "json"],
                                    check=True, capture_output=True, text=True)
            response = json.loads(result.stdout)
            if response.get("status") != "Accepted":
                raise RuntimeError(f"Apple did not accept this package: {response.get('id')} {response.get('status')}")
            run("/usr/bin/xcrun", "stapler", "staple", str(package))
            run("/usr/bin/xcrun", "stapler", "validate", str(package))
            run("/usr/sbin/spctl", "--assess", "--type", "install", "--verbose", str(package))
        shutil.copy2(package, destination)
        receipt = {"schemaVersion": 1, "version": version,
                   "packageSha256": hashlib.sha256(destination.read_bytes()).hexdigest(),
                   "sharedVsixSha256": hashlib.sha256(vsix).hexdigest(),
                   "signed": not args.unsigned, "notarized": args.notarize,
                   "nativeInstallationTested": False}
        (args.output_dir / f"EditorLM-Setup-{version}.verification.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
        print(f"Created {destination}. Native installation and UI acceptance still required; not published.")
        return destination


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--unsigned", action="store_true", help="Local testing only; do not distribute")
    parser.add_argument("--app-identity")
    parser.add_argument("--installer-identity")
    parser.add_argument("--notarize", action="store_true", help="Explicitly submit the signed package to Apple")
    parser.add_argument("--keychain-profile", help="Existing notarytool Keychain profile; never pass passwords")
    build(parser.parse_args())


if __name__ == "__main__":
    main()
