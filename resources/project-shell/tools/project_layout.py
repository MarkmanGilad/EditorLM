"""Shared EditorLM project-layout path validation."""
import errno
import hashlib
import time
import unicodedata
import json
import os
import re
import tempfile
from pathlib import Path, PurePosixPath

RESERVED = {"starter", "examples", "templates", "excluded"}
ARTIFACT_LANGUAGES = {"Arabic": "ar", "English": "en", "Spanish": "es", "French": "fr", "Hebrew": "he"}
RTL_ARTIFACTS = {"Arabic", "Hebrew"}


def artifact_language(root, *, missing="English"):
    """Read the writing choice only. Never infer it from the UI, OCR or a quotation."""
    settings = root / ".editorlm" / "PROJECT_SETTINGS.md"
    if not settings.is_file():
        return missing
    settings.resolve().relative_to(root.resolve())
    fields = re.findall(r"^artifact_language:[ \t]*([^\r\n]*)$", settings.read_text(encoding="utf-8"), re.MULTILINE)
    if len(fields) == 1:
        value = fields[0].strip()
        for name, code in ARTIFACT_LANGUAGES.items():
            if value in (name, code):
                return name
    raise ValueError("project_settings_invalid: unsupported artifact language")


def artifact_id(relative_path):
    """Keep the complete digest suffix even when the source name fills a directory entry."""
    stem = PurePosixPath(relative_path).stem
    slug = re.sub(r"[^A-Za-z0-9]+", "-", stem).strip("-").lower() or "source"
    digest = hashlib.sha256(relative_path.encode("utf-8")).hexdigest()[:12]
    # NTFS and common Unix filesystems limit each individual name to 255.
    # This slug is ASCII. Match the path used for direct text corrections.
    return f"{slug[:241]}--{digest}"


def local_io_root(root):
    """Use Windows' extended spelling for Python I/O, never for saved project links."""
    root = Path(root)
    if os.name != 'nt':
        return root
    if not root.is_absolute() or '..' in root.parts:
        raise ValueError('An absolute, normalized I/O root is required.')
    value = str(root)
    if value.startswith('\\\\?\\'):
        return root
    if value.startswith('\\\\'):
        value = 'UNC\\' + value[2:]
    return Path('\\\\?\\' + value)


def read_registry_text(path, *, missing_ok=False):
    """Retry just the read when another worker is atomically replacing the registry."""
    target = Path(path)
    # Match readRegistryText in sourceRegistry.ts. Start with a short retry,
    # then allow time for a longer Windows sharing violation to clear.
    delays = (0.05, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8)
    for attempt in range(len(delays) + 1):
        try:
            return target.read_bytes().decode("utf-8")
        except FileNotFoundError:
            # A disappearing file after a sharing failure is not a fresh project.
            if missing_ok and attempt == 0:
                return None
            raise
        except OSError as error:
            if attempt == len(delays) or error.errno not in (errno.EACCES, errno.EPERM, errno.EBUSY):
                raise
            time.sleep(delays[attempt] if os.name == 'nt' else 0.05)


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
