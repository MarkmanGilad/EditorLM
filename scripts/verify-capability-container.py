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
assert len(envelopes) == 5, "Expected all five initial releases"
assert os.getuid() != 0, "Service must not run as root"
count = 0
for file in envelopes:
    release = json.loads(base64.b64decode(json.loads(file.read_text())["payloadBase64"]))
    for asset in release["assets"]:
        with open_release_asset(root, release["id"], release["version"], asset):
            count += 1
    assert not os.access(file, os.W_OK), "Release storage must be read-only"
assert TestClient(app).get("/healthz").json()["status"] == "ok"
print(f"Non-root/read-only container health and {count} declared asset hashes passed")
