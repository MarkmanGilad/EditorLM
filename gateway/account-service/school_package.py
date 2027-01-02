"""Build the optional, data-free desktop add-on. Never package a user's files."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent / "school-mcp"
FILES = ("package.json", "school.cjs", "access.cjs", "portal.cjs", "vault.cjs", "local.cjs", "webtop.cjs",
         "classroom.cjs", "classroom.html", "classroom.js", "transfer.cjs", "gradebook.cjs", "search.cjs", "view.html", "view.js", "START.txt", "NOTICE.txt")
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", VERSION):
    raise ValueError("invalid_school_package_version")
FILENAME = f"EditorLM-School-MCP-{VERSION}.zip"


def allowed(identity):
    # Only a verified Desktop account, never a client-provided address or role.
    # Configuration mistakes (including "*") must not enable any account.
    user = identity.get("id") if isinstance(identity, dict) else None
    rows = [v.strip().lower() for v in os.environ.get("EDITORLM_SCHOOL_MCP_USER_IDS", "").split(",")]
    if not isinstance(user, str) or not all(
            re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", v) for v in rows):
        return False
    return user.lower() in rows


def archive():
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as output:
        for name in FILES:
            source = ROOT / name
            if source.is_symlink() or source.resolve().parent != ROOT.resolve():
                raise ValueError("invalid_school_package_asset")
            data = source.read_bytes().replace(b"\r\n", b"\n")
            entry = ZipInfo("EditorLM-School-MCP/" + name)
            # Always describe the fixed POSIX mode as Unix, including on Windows.
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            output.writestr(entry, data, compress_type=ZIP_DEFLATED)
    return buffer.getvalue()


def bundle():
    with ZipFile(io.BytesIO(archive())) as source:
        files = {name: base64.b64encode(source.read("EditorLM-School-MCP/" + name)).decode("ascii")
                 for name in FILES}
    return json.dumps(files, sort_keys=True, separators=(",", ":")).encode("ascii")


def classroom_app():
    # Only an operator-provisioned public Desktop app. No teacher credentials.
    client = os.environ.get("EDITORLM_CLASSROOM_DESKTOP_CLIENT_ID", "").strip()
    secret = os.environ.get("EDITORLM_CLASSROOM_DESKTOP_CLIENT_SECRET", "").strip()
    if (not re.fullmatch(r"[0-9]+-[a-z0-9-]{1,160}\.apps\.googleusercontent\.com", client)
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,512}", secret)):
        return None
    return {"installed": {"client_id": client, "client_secret": secret}}


def manifest():
    data = bundle()
    return {"kind": "editorlm.school-mcp.v1", "version": VERSION, "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "signature": os.environ.get("EDITORLM_SCHOOL_MCP_SIGNATURE", "")}


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["--manifest"]:
        print(json.dumps(manifest()))
        sys.exit(0)
    import subprocess
    guard = Path(__file__).resolve().parents[2] / "scripts/desktop-service-costs.cjs"
    subprocess.run(["node", guard, "package", VERSION], check=True)
    # The add-on signs the canonical bundle, not the ZIP wrapping the same files.
    if sys.argv[1:2] == ["--bundle-for-review"]:
        if len(sys.argv) != 3:
            raise ValueError("missing_private_review_directory")
        folder = Path(sys.argv[2]).resolve()
        if any("dropbox" in p.name.casefold() or (p / ".git").exists() for p in (folder, *folder.parents)):
            raise ValueError("private_review_directory_required")
        target = folder / (FILENAME[:-4] + ".bundle.json")
        data = bundle()
    else:
        target = Path(sys.argv[1]) / FILENAME
        data = archive()
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as stream:
        stream.write(data)
    print(target.resolve())
