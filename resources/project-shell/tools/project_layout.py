"""Shared EditorLM project-layout path validation."""
import unicodedata
import json
import os
import re
import tempfile
from pathlib import Path, PurePosixPath

RESERVED = {"starter", "examples", "templates", "excluded"}


def ensure_managed_directory(root, *levels, direct=False):
    """Create an output directory below an existing project's .editorlm, one level at a time."""
    if any(not name or name in {'.', '..'} or any(c in name for c in '/\\:') for name in levels):
        raise ValueError('Invalid managed directory name.')
    # On Windows, resolving a missing two-level path while another process
    # creates its parent can return an extended path with a different drive
    # spelling. Only resolve existing directories, never strip path prefixes.
    directory = root
    for level, name in enumerate(('.editorlm', *levels)):
        directory = directory / name
        if direct and (directory.is_symlink() or (hasattr(directory, 'is_junction') and directory.is_junction())):
            raise ValueError('Managed directory must not be redirected.')
        if level:
            directory.mkdir(exist_ok=True)
        resolved = directory.resolve(strict=True)
        resolved.relative_to(root)
        if not resolved.is_dir() or (direct and resolved != directory.absolute()):
            raise ValueError('Managed directory must not be redirected.')
    return directory


def publish_immutable(path, data, mismatch):
    """A failed writer must never leave a partial image that prevents retry."""
    parent = path.parent.resolve(strict=True)

    def existing():
        if path.is_symlink():
            raise ValueError(mismatch)
        if not path.exists():
            return False
        path.resolve(strict=True).relative_to(parent)
        if path.read_bytes() != data:
            raise ValueError(mismatch)
        return True

    if existing():
        return
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=parent, delete=False, suffix='.tmp') as output:
            temporary = Path(output.name)
            output.write(data)
        if existing():
            return
        # Concurrent writers for the same digest publish identical complete bytes.
        # Windows rename refuses to replace an already published file.
        try:
            if os.name == 'nt':
                temporary.rename(path)
            else:
                temporary.replace(path)
        except OSError:
            if not existing():
                raise
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def layout_version(project_root):
    try:
        text = (project_root / ".editorlm" / "PROJECT_SETTINGS.md").read_text(encoding="utf-8")
        match = re.search(r"^layout_version:\s*([12])\s*$", text, re.MULTILINE)
        if match:
            return int(match.group(1))
    except OSError:
        pass
    try:
        value = json.loads((project_root / ".editorlm" / "state" / "project-settings.json").read_text(encoding="utf-8"))
        return 2 if value.get("layoutVersion") == 2 else 1
    except (OSError, ValueError, TypeError):
        return 1

def require_evidence_source(project_root, value):
    value = unicodedata.normalize("NFC", str(value)).replace("\\", "/")
    raw_parts = value.split("/")
    if (not value or value.startswith("/") or re.match(r"^[A-Za-z]:(?:/|$)", value)
            or len(raw_parts) < 2 or any(part in {"", ".", ".."} for part in raw_parts)
            or raw_parts[0] != "sources"):
        raise ValueError("Source must be a relative file path beneath sources/.")
    path = PurePosixPath(*raw_parts)
    if layout_version(project_root) >= 2 and path.parts[1].lower() in RESERVED:
        raise ValueError(f"Reserved source-material path is not evidence: {path.as_posix()}")
    return path.as_posix()


def existing_project_path(root, relative):
    value = unicodedata.normalize("NFC", str(relative))
    parts = value.split("/")
    if value.startswith("/") or "\\" in value or any(p in {"", ".", ".."} for p in parts):
        raise ValueError("Invalid project-relative path.")
    base = root.resolve()
    current = base
    for part in parts:
        matches = [p for p in current.iterdir() if unicodedata.normalize("NFC", p.name) == part]
        if len(matches) > 1:
            raise ValueError("Unicode path collision; distinct files cannot share one NFC identity.")
        if not matches:
            raise FileNotFoundError(value)
        current = matches[0].resolve()
        current.relative_to(base)
    return current
