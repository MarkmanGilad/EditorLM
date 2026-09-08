"""Shared EditorLM project-layout path validation."""
import unicodedata
import json
import re
from pathlib import PurePosixPath

RESERVED = {"starter", "examples", "templates", "excluded"}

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
