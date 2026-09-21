"""Read-only Git release snapshots for deployment and rollback smoke checks."""
from __future__ import annotations

import os
import subprocess
import tarfile
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

from deployment_guard import DeploymentFailure, require, validate_commit

ASSETS = (
    "package.json", "gateway/skill-service/manifest.json", "gateway/skill-service/PROTECTION.md",
    "gateway/skill-service/skills", "gateway/skill-service/workflow",
    "gateway/skill-service/shared-references", "gateway/skill-service/law",
)
MAX_BYTES = 64 * 1024 * 1024
MAX_FILES = 2000


def extract_assets(stream, root: Path):
    """No extractall: reject links, traversal, duplicates and unexpected files."""
    total, count, seen = 0, 0, set()
    with tarfile.open(fileobj=stream, mode="r|") as archive:
        for member in archive:
            path = PurePosixPath(member.name)
            require(not path.is_absolute() and path.parts and ".." not in path.parts
                    and "\\" not in member.name and ":" not in member.name,
                    "deployment_snapshot_path_invalid")
            name = str(path)
            # Git also emits ancestor directory entries for selected subtrees.
            allowed = any(name == asset or name.startswith(asset + "/") for asset in ASSETS)
            ancestor = member.isdir() and any(asset.startswith(name + "/") for asset in ASSETS)
            require(allowed or ancestor, "deployment_snapshot_path_invalid")
            require(member.isfile() or member.isdir(), "deployment_snapshot_type_invalid")
            require(name not in seen, "deployment_snapshot_duplicate")
            seen.add(name)
            count += 1
            total += member.size
            require(count <= MAX_FILES and 0 <= member.size <= MAX_BYTES and total <= MAX_BYTES,
                    "deployment_snapshot_too_large")
            target = root.joinpath(*path.parts)
            require(root.resolve() in target.resolve().parents, "deployment_snapshot_path_invalid")
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as source, target.open("xb") as output:
                    remaining = member.size
                    while remaining:
                        block = source.read(min(remaining, 65536))
                        require(block, "deployment_snapshot_truncated")
                        output.write(block)
                        remaining -= len(block)
    require((root / "package.json").is_file() and (root / "gateway/skill-service/manifest.json").is_file(),
            "deployment_snapshot_incomplete")


@contextmanager
def release_snapshot(repository: Path, commit: str):
    validate_commit(commit)
    # A local object read only: no checkout, worktree/index changes, Git hooks,
    # credential helpers or automatic fetching from a partial clone.
    environment = {key: value for key, value in os.environ.items()
                   if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"}}
    environment.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                       GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1")
    with tempfile.TemporaryDirectory(prefix="editorlm-deployment-snapshot-") as directory:
        root = Path(directory)
        try:
            process = subprocess.Popen(["git", "archive", "--format=tar", commit, "--", *ASSETS],
                                       cwd=repository, env=environment, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            timer = threading.Timer(30, process.kill)
            timer.daemon = True
            timer.start()
            try:
                with process.stdout:
                    extract_assets(process.stdout, root)
                require(process.wait(timeout=5) == 0, "deployment_snapshot_git_failed")
            finally:
                timer.cancel()
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=5)
        except DeploymentFailure:
            raise
        except Exception:
            raise DeploymentFailure("deployment_snapshot_failed") from None
        # Never execute scripts from the previous release. The current reviewed
        # checker uses only its manifest, protected text and deterministic law data.
        yield root
