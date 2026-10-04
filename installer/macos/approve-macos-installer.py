"""Build, sign, submit to Apple and verify a Mac installer using existing Keychain credentials.
No credentials are accepted or saved by this script. Run on the signing Mac.
"""
import argparse
import hashlib
import json
import tempfile
import zipfile
import re
import subprocess
import sys
from pathlib import Path


def command(args):
    bundle = args.bundle.expanduser().resolve()
    match = re.fullmatch(r"EditorLM-Setup-(\d+\.\d+\.\d+)-macOS.zip", bundle.name)
    if not match or not bundle.is_file():
        raise ValueError("Provide an existing versioned EditorLM macOS ZIP.")
    if not args.signer.strip() or not args.keychain_profile.strip():
        raise ValueError("Signer and Keychain profile cannot be empty.")
    output = args.output_dir or bundle.parent / f"EditorLM-{match[1]}-signed"
    return [sys.executable, str(Path(__file__).with_name("build-native-macos-installer.py")),
            "--bundle", str(bundle), "--output-dir", str(output),
            "--app-identity", "Developer ID Application: " + args.signer,
            "--installer-identity", "Developer ID Installer: " + args.signer,
            "--notarize", "--keychain-profile", args.keychain_profile]


def upload(output, version):
    """Publish only the exact Apple-approved pair; never replace a different remote file."""
    output = Path(output)
    package = output / f"EditorLM-Setup-{version}.pkg"
    receipt_path = output / f"EditorLM-Setup-{version}.verification.json"
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    if receipt.get("version") != version or receipt.get("signed") is not True or receipt.get("notarized") is not True:
        raise ValueError("A matching signed and notarized verification receipt is required.")
    if hashlib.sha256(package.read_bytes()).hexdigest() != receipt.get("packageSha256"):
        raise ValueError("Package does not match its verification receipt.")
    repo, tag = "MarkmanGilad/EditorLM-Downloads", f"v{version}"
    def assets():
        result = subprocess.run(["gh", "release", "view", tag, "--repo", repo, "--json", "assets,isDraft"],
                                check=True, capture_output=True, text=True)
        release = json.loads(result.stdout)
        if release.get("isDraft"):
            raise ValueError("Publish the verified cross-platform release first.")
        return {a["name"]: a for a in release["assets"]}
    current = assets()
    vsix = current.get(f"editorlm-{version}.vsix", {})
    if vsix.get("digest") != "sha256:" + receipt.get("sharedVsixSha256", ""):
        raise ValueError("Signed installer does not match the released VSIX.")
    for file in (package, receipt_path):
        digest = "sha256:" + hashlib.sha256(file.read_bytes()).hexdigest()
        existing = current.get(file.name)
        if existing:
            if existing.get("digest") != digest or existing.get("size") != file.stat().st_size:
                raise ValueError("Refusing to overwrite a different uploaded artifact: " + file.name)
        else:
            subprocess.run(["gh", "release", "upload", tag, str(file), "--repo", repo], check=True)
        verified = assets().get(file.name, {})
        if verified.get("digest") != digest or verified.get("size") != file.stat().st_size:
            raise ValueError("Remote upload verification failed: " + file.name)
    print(f"Uploaded and verified PKG and receipt: https://github.com/{repo}/releases/tag/{tag}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--signer", help="Name and team in existing identities, e.g. Name (TEAMID)")
    parser.add_argument("--keychain-profile", default="editorlm-notary")
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--upload-only", action="store_true", help="Upload an already approved PKG and receipt without signing again")
    args = parser.parse_args()
    match = re.fullmatch(r"EditorLM-Setup-(\d+\.\d+\.\d+)-macOS.zip", args.bundle.name)
    if not match or not args.bundle.is_file():
        parser.error("Provide an existing versioned macOS ZIP.")
    version = match[1]
    output = args.output_dir or args.bundle.expanduser().resolve().parent / f"EditorLM-{version}-signed"
    if not args.upload_only:
        if not args.signer:
            parser.error("--signer is required unless --upload-only is selected")
        print("Building, signing and submitting to Apple, then uploading the approved pair.", flush=True)
        build_command = command(args)
        builder = Path(build_command[1])
        if builder.is_file():
            subprocess.run(build_command, check=True)
        else:
            # A downloaded standalone script uses the builder in the verified release ZIP.
            with tempfile.TemporaryDirectory(prefix="editorlm-approve-") as staging:
                with zipfile.ZipFile(args.bundle) as archive:
                    member = f"EditorLM-Setup-{version}-macOS/native/build-native-macos-installer.py"
                    builder = Path(staging) / "build-native-macos-installer.py"
                    builder.write_bytes(archive.read(member))
                build_command[1] = str(builder)
                subprocess.run(build_command, check=True)
    upload(output, version)


if __name__ == "__main__":
    main()
