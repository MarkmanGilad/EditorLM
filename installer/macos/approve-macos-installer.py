"""Build, sign, submit to Apple and verify a Mac installer using existing Keychain credentials.
No credentials are accepted or saved by this script. Run on the signing Mac.
"""
import argparse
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--signer", required=True, help="Name and team in existing identities, e.g. Name (TEAMID)")
    parser.add_argument("--keychain-profile", default="editorlm-notary")
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    print("Building and signing, then submitting the installer to Apple. Approval may take time.", flush=True)
    subprocess.run(command(args), check=True)


if __name__ == "__main__":
    main()
