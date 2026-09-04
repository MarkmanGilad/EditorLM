"""Install one release-pinned private Node executable; never modify PATH or install an agent."""
import argparse
import hashlib
import io
import json
import os
import platform
import re
import subprocess
import tarfile
import tempfile
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path


def atomic_write(destination, data):
    fd, temporary = tempfile.mkstemp(prefix="node-write-", dir=destination.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, destination)
    finally:
        Path(temporary).unlink(missing_ok=True)


def archive_files(archive, target_os, member):
    """Read only bounded regular members, including Node's third-party notices."""
    license_member = member.split("/")[0] + "/LICENSE"
    members = [(member, 150 * 1024 * 1024), (license_member, 5 * 1024 * 1024)]
    result = []
    if target_os == "win32":
        with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
            for name, limit in members:
                if bundle.namelist().count(name) != 1:
                    raise ValueError("node_archive_member_invalid")
                info = bundle.getinfo(name)
                mode = (info.external_attr >> 16) & 0o170000
                if not 0 < info.file_size <= limit or info.is_dir() or mode not in (0, 0o100000):
                    raise ValueError("node_archive_member_invalid")
                result.append(bundle.read(info))
    else:
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as bundle:
            for name, limit in members:
                matches = [item for item in bundle.getmembers() if item.name == name]
                if len(matches) != 1 or not matches[0].isfile() or not 0 < matches[0].size <= limit:
                    raise ValueError("node_archive_member_invalid")
                result.append(bundle.extractfile(matches[0]).read())
    return result


def install(manifest_path, runtime_root):
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    if manifest.get("schemaVersion") != 1:
        raise ValueError("node_manifest_schema_unsupported")
    target_os = {"Windows": "win32", "Darwin": "darwin"}.get(platform.system())
    target_arch = {"AMD64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}.get(platform.machine())
    entries = [item for item in manifest.get("releases", []) if item.get("os") == target_os and item.get("arch") == target_arch]
    if len(entries) != 1:
        raise ValueError("node_release_not_published_for_target")
    release = entries[0]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", release.get("version", "")) or not re.fullmatch(r"[a-f0-9]{64}", release.get("sha256", "")):
        raise ValueError("node_release_integrity_metadata_missing")
    url = urllib.parse.urlparse(release["url"])
    if url.scheme != "https" or url.netloc != "nodejs.org" or not url.path.startswith("/dist/") or url.query or url.fragment:
        raise ValueError("node_release_origin_invalid")
    root = Path(runtime_root).resolve()
    root.mkdir(parents=True, exist_ok=True)
    target = root / ("node.exe" if target_os == "win32" else "node")
    receipt_path = root / "node-receipt.json"
    license_path = root / "node-LICENSE"
    if target.is_file() and receipt_path.is_file():
        try:
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            receipt = {}
        if isinstance(receipt, dict) and receipt.get("version") == release["version"] and receipt.get("archiveSha256") == release["sha256"] and hashlib.sha256(target.read_bytes()).hexdigest() == receipt.get("executableSha256") and license_path.is_file() and hashlib.sha256(license_path.read_bytes()).hexdigest() == receipt.get("licenseSha256"):
            return
    with urllib.request.urlopen(release["url"], timeout=120) as response:
        final = urllib.parse.urlparse(response.geturl())
        if final.scheme != "https" or final.netloc != "nodejs.org":
            raise ValueError("node_download_redirect_rejected")
        archive = response.read(128 * 1024 * 1024 + 1)
    if len(archive) > 128 * 1024 * 1024 or hashlib.sha256(archive).hexdigest() != release["sha256"]:
        raise ValueError("node_download_integrity_invalid")
    executable, license_bytes = archive_files(archive, target_os, release["executableMember"])
    # Archive paths are never extracted. The receipt is committed last.
    fd, temporary = tempfile.mkstemp(prefix="node-", suffix=".exe" if target_os == "win32" else "", dir=root)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(executable)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, 0o700)
        probe = subprocess.run([temporary, "-e", "require('node:sqlite'); process.stdout.write(process.versions.node)"], capture_output=True, text=True, timeout=15)
        if probe.returncode != 0 or probe.stdout != release["version"]:
            raise ValueError("node_runtime_version_or_sqlite_invalid")
        atomic_write(license_path, license_bytes)
        os.replace(temporary, target)
        receipt = {"schemaVersion": 1, "version": release["version"], "archiveSha256": release["sha256"], "executableSha256": hashlib.sha256(executable).hexdigest(), "licenseSha256": hashlib.sha256(license_bytes).hexdigest()}
        atomic_write(receipt_path, json.dumps(receipt).encode("utf-8"))
    finally:
        Path(temporary).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--runtime-root", required=True)
    args = parser.parse_args()
    install(args.manifest, args.runtime_root)
