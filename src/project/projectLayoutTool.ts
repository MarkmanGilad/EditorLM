export function buildProjectLayoutPythonTool(): string {
  return `"""Shared EditorLM project-layout path validation."""
import json
import re
from pathlib import PurePosixPath

RESERVED = {"starter", "examples", "templates"}

def layout_version(project_root):
    try:
        text = (project_root / ".editorlm" / "PROJECT_SETTINGS.md").read_text(encoding="utf-8")
        match = re.search(r"^layout_version:\\s*([12])\\s*$", text, re.MULTILINE)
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
    value = str(value).replace("\\\\", "/")
    raw_parts = value.split("/")
    if (not value or value.startswith("/") or re.match(r"^[A-Za-z]:(?:/|$)", value)
            or len(raw_parts) < 2 or any(part in {"", ".", ".."} for part in raw_parts)
            or raw_parts[0] != "sources"):
        raise ValueError("Source must be a relative file path beneath sources/.")
    path = PurePosixPath(*raw_parts)
    if layout_version(project_root) >= 2 and path.parts[1].lower() in RESERVED:
        raise ValueError(f"Reserved source-material path is not evidence: {path.as_posix()}")
    return path.as_posix()
`;
}
