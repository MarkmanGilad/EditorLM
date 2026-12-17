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
FILES = ("package.json", "school.cjs", "portal.cjs", "vault.cjs", "local.cjs", "webtop.cjs",
         "classroom.cjs", "classroom.html", "classroom.js", "transfer.cjs", "gradebook.cjs", "search.cjs", "view.html", "view.js", "START.txt", "NOTICE.txt")
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", VERSION):
    raise ValueError("invalid_school_package_version")
FILENAME = f"EditorLM-School-MCP-{VERSION}.zip"


def allowed(identity):
    # Called only after normal Desktop download authorization. Empty closes access.
    rule = os.environ.get("EDITORLM_SCHOOL_MCP_USER_IDS", "*").strip()
    user = identity.get("id")
    return bool(user and (rule == "*" or user in {item.strip() for item in rule.split(",")}))


def archive():
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as output:
        for name in FILES:
            source = ROOT / name
            if source.is_symlink() or source.resolve().parent != ROOT.resolve():
                raise ValueError("invalid_school_package_asset")
            data = source.read_bytes().replace(b"\r\n", b"\n")
            entry = ZipInfo("EditorLM-School-MCP/" + name)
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
    target = Path(sys.argv[1]) / FILENAME
    data = archive()
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as stream:
        stream.write(data)
    print(target.resolve())
