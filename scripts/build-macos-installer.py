from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def add_file(archive: ZipFile, archive_path: str, data: bytes, mode: int) -> None:
    info = ZipInfo(archive_path)
    info.create_system = 3
    info.external_attr = (mode & 0xFFFF) << 16
    info.compress_type = ZIP_DEFLATED
    archive.writestr(info, data)


def normalized_text(path: Path) -> bytes:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n").encode("utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the unsigned EditorLM macOS beta installer bundle.")
    parser.add_argument("--version", required=True)
    parser.add_argument("--repository-root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()

    root = args.repository_root.resolve()
    version = args.version
    release = root / "release" / "candidates"
    release.mkdir(parents=True, exist_ok=True)
    vsix = release / f"editorlm-{version}.vsix"
    if not vsix.is_file():
        raise SystemExit(f"Expected VSIX was not found: {vsix}")

    installer_root = root / "installer"
    macos_root = installer_root / "macos"
    prefix = f"EditorLM-Setup-{version}-macOS"
    packages = json.loads((installer_root / 'third-party-manifest.json').read_text(encoding='utf-8'))['packages']
    bundled = []
    for package in packages:
        if 'macos' not in package['platforms']:
            continue
        source = root / 'release/third-party' / package['path']
        if not source.is_file():
            raise SystemExit(f"Missing or invalid bundled installer: {package['name']}")
        with source.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != package['sha256']:
                raise SystemExit(f"Missing or invalid bundled installer: {package['name']}")
        bundled.append((package['name'], source))
    output = release / f"{prefix}.zip"
    output.unlink(missing_ok=True)

    command = normalized_text(macos_root / "Install-EditorLM.command").replace(
        b"__EDITORLM_VERSION__", version.encode("ascii")
    )
    with ZipFile(output, "w") as archive:
        for name, source in bundled:
            archive.write(source, f'{prefix}/third-party/{name}')
        add_file(archive, f'{prefix}/THIRD_PARTY_INSTALLERS.txt', normalized_text(installer_root / 'THIRD_PARTY_INSTALLERS.txt'), 0o100644)
        add_file(archive, f'{prefix}/third-party-manifest.json', normalized_text(installer_root / 'third-party-manifest.json'), 0o100644)
        for name in ("install-node-runtime.py", "node-runtime-manifest.json", "prepare-print.cjs", "prepare-print-vsix.py", "verify-installed-vsix.py"):
            add_file(archive, f"{prefix}/{name}", normalized_text(installer_root / name), 0o100644)
        add_file(archive, f"{prefix}/Install EditorLM.command", command, 0o100755)
        add_file(archive, f"{prefix}/EditorLM-Admin.applescript", normalized_text(macos_root / "EditorLM-Admin.applescript"), 0o100644)
        for native_name in ("EditorLMSetup.swift", "postinstall", "approve-macos-installer.py"):
            add_file(archive, f"{prefix}/native/{native_name}", normalized_text(macos_root / native_name), 0o100644)
        add_file(archive, f"{prefix}/native/build-native-macos-installer.py", normalized_text(root / "scripts/build-native-macos-installer.py"), 0o100644)
        add_file(archive, f"{prefix}/EditorLM-Consent.js", normalized_text(macos_root / "EditorLM-Consent.js"), 0o100644)
        add_file(archive, f"{prefix}/README.txt", normalized_text(macos_root / "README.txt"), 0o100644)
        add_file(archive, f"{prefix}/python-requirements-runtime.txt", normalized_text(installer_root / "python-requirements-runtime.txt"), 0o100644)
        add_file(archive, f"{prefix}/{vsix.name}", vsix.read_bytes(), 0o100644)
        rtf = root / "release" / "rtf-editor" / "editorlm-rtf-3.3.8.vsix"
        add_file(archive, f"{prefix}/{rtf.name}", rtf.read_bytes(), 0o100644)
        office = root / "release" / "office-viewer" / "editorlm-office-0.86.5.vsix"
        add_file(archive, f"{prefix}/{office.name}", office.read_bytes(), 0o100644)
        rtl = root / "release/copilot-rtl/editorlm-copilot-rtl-2.3.9.vsix"
        add_file(archive, f"{prefix}/{rtl.name}", rtl.read_bytes(), 0o100644)
        rtl_source = root / "vendor/copilot-rtl"
        for source in sorted(rtl_source.rglob("*")):
            if source.is_file():
                add_file(archive, f"{prefix}/copilot-rtl/{source.relative_to(rtl_source).as_posix()}", source.read_bytes(), 0o100644)
        email = root / "release" / "email-reader" / "editorlm-email-0.2.7.vsix"
        add_file(archive, f"{prefix}/{email.name}", email.read_bytes(), 0o100644)

    print(f"Created unsigned macOS test candidate (not published): {output}")


if __name__ == "__main__":
    main()
