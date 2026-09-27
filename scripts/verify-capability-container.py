"""Run inside the built service container with --network none --read-only."""
import base64
import json
import os
from pathlib import Path

from fastapi.testclient import TestClient
from app import app
from capability_assets import open_release_asset

root = Path(os.environ["EDITORLM_CAPABILITY_ASSET_ROOT"])
envelopes = list(root.glob("*/*/envelope.json"))
assert len(envelopes) >= 5, "Expected the complete capability set"
assert os.getuid() != 0, "Service must not run as root"
count = 0
capability_ids = set()
for file in envelopes:
    release = json.loads(base64.b64decode(json.loads(file.read_text())["payloadBase64"]))
    capability_ids.add(release["id"])
    for asset in release["assets"]:
        with open_release_asset(root, release["id"], release["version"], asset):
            count += 1
    assert not os.access(file, os.W_OK), "Release storage must be read-only"
assert {"editorlm.core", "provider.codex", "provider.claude-code", "provider.github-copilot", "medical.il-disability", "ocr.fra"} <= capability_ids
assert TestClient(app).get("/healthz").json()["status"] == "ok"
print(f"Non-root/read-only container health and {count} declared asset hashes passed")
