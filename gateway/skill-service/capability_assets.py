"""Open only a declared, hash-verified regular file below managed release storage."""
import hashlib
from pathlib import Path
import stat

from capability_resolution import asset_path
from capability_store import ID_PATTERN, VERSION_PATTERN


def open_release_asset(root: Path, identity: str, version: str, asset: dict):
    if not ID_PATTERN.fullmatch(identity) or not VERSION_PATTERN.fullmatch(version):
        raise ValueError("capability_asset_unavailable")
    relative = asset_path(asset["path"])
    base = root.resolve(strict=True)
    target = base
    for component in [identity, version, *relative.split("/")]:
        target = target / component
        if target.is_symlink() or not target.resolve(strict=True).is_relative_to(base):
            raise ValueError("capability_asset_unavailable")
    handle = target.open("rb")
    try:
        from os import fstat
        metadata = fstat(handle.fileno())
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size != asset["size"]:
            raise ValueError("capability_asset_unavailable")
        digest = hashlib.sha256()
        while data := handle.read(1024 * 1024):
            digest.update(data)
        if digest.hexdigest() != asset["sha256"]:
            raise ValueError("capability_asset_unavailable")
        handle.seek(0)
        return handle
    except BaseException:
        handle.close()
        raise
