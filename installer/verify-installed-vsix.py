"""Read-only reuse check: match the selected profile and every packaged payload file."""
import argparse
import json
import re
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def read_json(path):
    if path.is_symlink():
        raise ValueError("extension_inventory_unsafe_path")
    return json.loads(path.read_text(encoding="utf-8-sig"))


def matches(vsix, user_root, profile_name, extensions_root):
    with ZipFile(vsix) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise ValueError("extension_archive_invalid")
        expected = json.loads(archive.read("extension/package.json"))
        identifier = expected["publisher"] + "." + expected["name"]
        version = expected["version"]
        registry_path = user_root / "globalStorage/storage.json"
        if not registry_path.is_file():
            return False
        profiles = [p for p in read_json(registry_path).get("userDataProfiles", []) if p.get("name") == profile_name]
        if len(profiles) != 1 or not re.fullmatch(r"[a-zA-Z0-9_-]+", profiles[0].get("location", "")):
            raise ValueError("extension_profile_identity_ambiguous")
        profile = profiles[0]
        inventory = (extensions_root / "extensions.json" if profile.get("useDefaultFlags", {}).get("extensions")
                     else user_root / "profiles" / profile["location"] / "extensions.json")
        if not inventory.is_file():
            return False
        entries = read_json(inventory)
        if not isinstance(entries, list):
            raise ValueError("extension_inventory_invalid")
        entries = [e for e in entries if e.get("identifier", {}).get("id", "").lower() == identifier.lower()]
        if not entries:
            return False
        if len(entries) != 1:
            raise ValueError("extension_registration_ambiguous")
        entry = entries[0]
        if entry.get("version") != version:
            return False
        relative = entry.get("relativeLocation")
        if relative is not None:
            if not re.fullmatch(r"[a-zA-Z0-9_.-]+", relative) or relative in (".", ".."):
                raise ValueError("extension_location_invalid")
            directory = extensions_root / relative
        else:
            uri = entry.get("location", {})
            if uri.get("scheme") != "file" or uri.get("authority"):
                raise ValueError("extension_location_invalid")
            value = uri.get("path", "")
            if sys.platform == "win32":
                value = re.sub(r"^/(?=[a-zA-Z]:/)", "", value)
            directory = Path(value)
            if not directory.is_absolute() or directory.parent.resolve() != extensions_root.resolve():
                raise ValueError("extension_location_invalid")
        if directory.is_symlink() or extensions_root.is_symlink():
            raise ValueError("extension_location_unsafe")
        for name in names:
            if not name.startswith("extension/") or name.endswith("/"):
                continue
            relative_path = PurePosixPath(name[len("extension/"):])
            if relative_path.is_absolute() or ".." in relative_path.parts or "\\" in name or ":" in name:
                raise ValueError("extension_archive_unsafe_path")
            target = directory.joinpath(*relative_path.parts)
            if any(part.is_symlink() for part in [target, *target.parents] if part != extensions_root.parent):
                raise ValueError("extension_payload_unsafe_path")
            if not target.is_file():
                return False
            packaged = archive.read(name)
            if name == "extension/package.json":
                installed_manifest = read_json(target)
                installed_manifest.pop("__metadata", None)
                packaged_manifest = json.loads(packaged)
                packaged_manifest.pop("__metadata", None)
                if installed_manifest != packaged_manifest:
                    return False
            elif target.read_bytes() != packaged:
                return False
        return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--vsix", type=Path, required=True)
    parser.add_argument("--user-root", type=Path, required=True)
    parser.add_argument("--profile", required=True)
    parser.add_argument("--extensions-root", type=Path, required=True)
    args = parser.parse_args()
    try:
        reusable = matches(args.vsix, args.user_root, args.profile, args.extensions_root)
        print(json.dumps({"status": "verified-existing" if reusable else "installation-required"}))
        sys.exit(0 if reusable else 3)
    except (OSError, ValueError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
