"""EditorLM managed-runtime launch contract."""

import os
import sys
from pathlib import Path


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
    if not same_executable or sys.version.split()[0] != expected_version:
        raise RuntimeError("wrong_runtime")
