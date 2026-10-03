"""Prepare a private, locally downloaded Print VSIX before its first activation.

VS Code downloads and installs it in a temporary CLI-only extension directory.
The existing exact-hash guard prepares that copy. A bundled original archive
can supply the input; only the private prepared archive is deleted afterward.
"""
import argparse
import json
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile, is_zipfile


def repack(source, output, original, prepared):
    target = "extension/dist/extension.js"
    backup = target + ".editorlm-original"
    with ZipFile(source) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise ValueError("print_vsix_invalid_archive")
        if archive.read(target) != original or backup in names:
            raise ValueError("print_vsix_original_mismatch")
        with ZipFile(output, "x") as result:
            for entry in archive.infolist():
                result.writestr(entry, prepared if entry.filename == target else archive.read(entry))
            result.writestr(backup, original)


def prepare(stage, output, node, source_archive=None):
    inventory = json.loads((stage / "extensions/extensions.json").read_text(encoding="utf-8-sig"))
    entries = [e for e in inventory if e.get("identifier", {}).get("id") == "pdconsec.vscode-print"]
    if len(entries) != 1:
        raise ValueError("print_staging_registration_ambiguous")
    entry = entries[0]
    relative = entry.get("relativeLocation", "")
    if not relative or Path(relative).name != relative or "/" in relative or "\\" in relative or relative in (".", ".."):
        raise ValueError("print_staging_location_invalid")
    directory = stage / "extensions" / relative
    manifest = json.loads((directory / "package.json").read_text(encoding="utf-8"))
    if (manifest.get("publisher"), manifest.get("name"), manifest.get("version")) != ("pdconsec", "vscode-print", entry["version"]):
        raise ValueError("print_staging_manifest_mismatch")
    candidates = []
    archives = [source_archive] if source_archive is not None else (stage / "data/CachedExtensionVSIXs").iterdir()
    for file in archives:
        if not file.is_file() or file.is_symlink() or not is_zipfile(file):
            continue
        with ZipFile(file) as archive:
            if "extension/package.json" not in archive.namelist():
                continue
            package = json.loads(archive.read("extension/package.json"))
            if (package.get("publisher"), package.get("name"), package.get("version")) == ("pdconsec", "vscode-print", entry["version"]):
                candidates.append(file)
    if len(candidates) != 1:
        raise ValueError("print_downloaded_archive_ambiguous")
    source = candidates[0]
    helper = Path(__file__).with_name("prepare-print.cjs")
    result = subprocess.run([str(node), str(helper), str(directory)], capture_output=True, encoding="utf-8", timeout=60)
    if result.returncode:
        raise ValueError(result.stderr.strip() or "print_staging_preparation_failed")
    status = json.loads(result.stdout)["status"]
    if output.exists():
        raise ValueError("print_prepared_archive_already_exists")
    if status == "not-applicable":
        shutil.copyfile(source, output)
    else:
        target = directory / "dist/extension.js"
        repack(source, output, target.with_name(target.name + ".editorlm-original").read_bytes(), target.read_bytes())
    print(json.dumps({"status": status, "version": entry["version"], "archive": str(output)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--source", type=Path)
    args = parser.parse_args()
    prepare(args.stage, args.output, args.node, args.source)
