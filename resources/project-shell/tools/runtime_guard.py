"""EditorLM managed-runtime launch contract."""

import os
import re
import stat
import sys
from pathlib import Path


def installed_component_version(executable, component, fallback):
    """Read the version from the protected cloud installation, never from PATH output.

    The signed installer verifies archive contents and switches stable aliases to
    versioned /opt/editorlm/runtime directories. Legacy/local test installations
    retain their pinned version. Every canonical path segment must be root-owned
    and unwritable by group/others before its directory can supply a version.
    """
    if sys.platform != "linux":
        return fallback
    try:
        target = Path(executable).resolve(strict=True)
        runtime = Path("/opt/editorlm/runtime")
        relative = target.relative_to(runtime)
        if len(relative.parts) != 3 or relative.parts[1] != "bin":
            return fallback
        names = {"python": {"python3", "python3.12"}, "pandoc": {"pandoc"}}
        if relative.parts[2] not in names.get(component, set()):
            return fallback
        match = re.fullmatch(re.escape(component) + r"-(\d+\.\d+\.\d+)", relative.parts[0])
        if not match:
            return fallback
        for item in (target, *target.parents):
            info = item.stat()
            if info.st_uid != 0 or info.st_mode & 0o022:
                return fallback
            if item == target and not stat.S_ISREG(info.st_mode):
                return fallback
        return match.group(1)
    except (OSError, ValueError):
        return fallback


def verify_managed_runtime(require_configured=False):
    expected = os.environ.get("EDITORLM_MANAGED_RUNTIME")
    expected_version = os.environ.get("EDITORLM_MANAGED_RUNTIME_VERSION")
    # Direct source-tree invocation is retained only during the migration. The
    # MCP launcher always supplies both values and therefore fails closed.
    if not require_configured and not expected and not expected_version:
        return
    if not expected or not expected_version:
        raise RuntimeError("wrong_runtime")
    try:
        same_executable = Path(sys.executable).resolve() == Path(expected).resolve()
    except OSError:
        same_executable = False
    expected_version = installed_component_version(expected, "python", expected_version)
    if not same_executable or sys.version.split()[0] != expected_version:
        raise RuntimeError("wrong_runtime")
