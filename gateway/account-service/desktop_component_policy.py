"""Verify the same signed component metadata as the installed Desktop updater."""
import base64
import json
from pathlib import Path
import re

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key


def trust_file():
    site = Path(__file__).resolve().parent
    if site.name == "account-service":
        return site.parents[1] / "resources" / "capability-trust.json"
    return site / "capability-trust.json"


def _version(text):
    if not re.fullmatch(r"(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}", text, flags=re.ASCII):
        raise ValueError("invalid component version")
    return tuple(map(int, text.split(".")))


def _decode(text):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,8192}", text):
        raise ValueError("invalid component encoding")
    raw = base64.urlsafe_b64decode(text + "===")
    if base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=") != text:
        raise ValueError("invalid component encoding")
    return raw


def _verify(envelope):
    store = json.loads(trust_file().read_bytes())
    if store.get("schemaVersion") != 1:
        raise ValueError("invalid trust store")
    match, = (k for k in store["keys"] if k["id"] == envelope["keyId"])
    public_key = load_pem_public_key(match["publicKey"].encode("ascii"))
    if not isinstance(public_key, Ed25519PublicKey):
        raise ValueError("invalid key type")
    payload = _decode(envelope["payload"])
    signature = _decode(envelope["signature"])
    public_key.verify(signature, payload)
    return json.loads(payload.decode("utf-8"))


def component_offer(platform, row, *, mac_installer=None):
    """An invalid release must not take the other platform's updates offline."""
    try:
        if platform not in ("macos", "windows") or row.get("state") != "released":
            return None
        envelope = row["envelope"]
        manifest = _verify(envelope)
        if (manifest["kind"] != "editorlm.desktop-components.v1" or manifest["platform"] != platform
                or not re.fullmatch("[0-9a-f]{64}", manifest["sha256"])
                or type(manifest["bytes"]) is not int or not 0 < manifest["bytes"] <= 128 * 1024 * 1024):
            return None
        minimum = _version(manifest["minBase"])
        version = manifest["version"]
        target = _version(version)
        if target <= minimum:
            return None
        if platform == "macos" and mac_installer is not None:
            # The existing installer filter also checks Apple notarization.
            base = mac_installer()
            if (not base or base.get("signatureStatus") != "verified"
                    or not minimum <= _version(base["version"]) < target):
                return None
        return {"version": version, "file": f"EditorLM-Components-{version}.json.gz",
                "envelope": {key: envelope[key] for key in ("keyId", "payload", "signature")}}
    except (OSError, AttributeError, ValueError, TypeError, KeyError, RecursionError,
            InvalidSignature, UnsupportedAlgorithm):
        return None
