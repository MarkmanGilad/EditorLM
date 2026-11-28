"""Catalog transport validation, not a replacement for client Ed25519 verification.

Only server-owned database records enter here. Publication must verify signatures;
clients independently verify every envelope before using it for installation.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re

MAX_PAYLOAD_BYTES = 2 * 1024 * 1024
ID_PATTERN = re.compile(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*")
VERSION_PATTERN = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
CATEGORIES = {"core", "provider", "expertise", "ocr-language"}
SHARED_CORE_CLIENT = (2, 7, 9)
SHARED_CORE_TARGETS = {("win32", "x64"), ("darwin", "arm64"), ("darwin", "x64"), ("linux", "x64")}


def client_version_tuple(value: str) -> tuple[int, ...]:
    if not isinstance(value, str) or not VERSION_PATTERN.fullmatch(value):
        raise ValueError()
    return tuple(int(part) for part in value.split("."))


def shared_core(payload: dict) -> bool:
    components = payload.get("components")
    return (payload.get("id") == "editorlm.core" and payload.get("category") == "core"
            and payload.get("assets") == [] and payload.get("dependencies") == []
            and isinstance(components, list) and len(components) == 1
            and isinstance(components[0], dict) and components[0].get("type") == "managed-skills"
            and components[0].get("handlerVersion") == 1
            and isinstance(components[0].get("config"), dict) and set(components[0]["config"]) == {"skills"}
            and isinstance(components[0]["config"]["skills"], list)
            and client_version_tuple(payload.get("minimumClientVersion")) >= SHARED_CORE_CLIENT
            and len(payload["targets"]) == len(SHARED_CORE_TARGETS)
            and {(target["os"], target["arch"]) for target in payload["targets"]} == SHARED_CORE_TARGETS)


def catalog_response(rows: object, *, category: str | None = None,
                     os: str | None = None, arch: str | None = None,
                     include_linux: bool = False, client_version: str | None = None) -> dict:
    """Fail the whole response on corrupt data; never disguise an outage as no packages."""
    try:
        if not isinstance(rows, list) or len(rows) > 1000:
            raise ValueError()
        entries = []
        seen = set()
        for row in rows:
            if not isinstance(row, dict):
                raise ValueError()
            envelope = row["signed_envelope"]
            if not isinstance(envelope, dict) or envelope.get("schemaVersion") != 1:
                raise ValueError()
            encoded = envelope["payloadBase64"]
            if not isinstance(encoded, str) or len(encoded) > ((MAX_PAYLOAD_BYTES + 2) // 3) * 4:
                raise ValueError()
            payload_bytes = base64.b64decode(encoded, validate=True)
            if len(payload_bytes) > MAX_PAYLOAD_BYTES or base64.b64encode(payload_bytes).decode() != encoded:
                raise ValueError()
            if hashlib.sha256(payload_bytes).hexdigest() != envelope["sha256"]:
                raise ValueError()
            signature = base64.b64decode(envelope["signatureBase64"], validate=True)
            if len(signature) != 64 or base64.b64encode(signature).decode() != envelope["signatureBase64"]:
                raise ValueError()
            payload = json.loads(payload_bytes.decode("utf-8"))
            if not isinstance(payload, dict) or payload.get("schemaVersion") != 1:
                raise ValueError()
            if not isinstance(payload.get("keyId"), str) or not payload["keyId"] or payload["keyId"] != envelope.get("keyId"):
                raise ValueError()
            identity = row["capability_id"], row["version"]
            if not isinstance(identity[0], str) or len(identity[0]) > 128 or not ID_PATTERN.fullmatch(identity[0]):
                raise ValueError()
            if not isinstance(identity[1], str) or not VERSION_PATTERN.fullmatch(identity[1]):
                raise ValueError()
            if identity in seen or payload.get("id") != identity[0] or payload.get("version") != identity[1]:
                raise ValueError()
            seen.add(identity)
            if row["category"] not in CATEGORIES or payload.get("category") != row["category"]:
                raise ValueError()
            if row["release_status"] not in {"published", "superseded"}:
                raise ValueError()
            targets = payload["targets"]
            if not isinstance(targets, list) or not targets or len(targets) > 4:
                raise ValueError()
            for target in targets:
                if not isinstance(target, dict) or target.get("os") not in {"win32", "darwin", "linux"} or target.get("arch") not in {"x64", "arm64"}:
                    raise ValueError()
            linux = any(target["os"] == "linux" for target in targets)
            common_core = shared_core(payload) if linux and not all(target["os"] == "linux" for target in targets) else False
            if linux and not all(target["os"] == "linux" for target in targets) and not common_core:
                raise ValueError()
            # Validate first, then protect legacy clients that verify every
            # envelope and do not understand Linux, even for other platforms.
            if common_core and (client_version is None or client_version_tuple(client_version) < SHARED_CORE_CLIENT):
                continue
            if client_version is not None and client_version_tuple(payload["minimumClientVersion"]) > client_version_tuple(client_version):
                continue
            if linux and not common_core and os != "linux" and not include_linux:
                continue
            if category is not None and category != row["category"]:
                continue
            if not any((os is None or target["os"] == os) and (arch is None or target["arch"] == arch) for target in targets):
                continue
            entries.append({"id": identity[0], "version": identity[1], "category": row["category"],
                            "releaseStatus": row["release_status"], "envelope": envelope})
        entries.sort(key=lambda entry: (entry["id"], entry["version"]))
        # Account-scoped content fingerprint, not a globally monotonic release number.
        version = hashlib.sha256(json.dumps(entries, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        return {"schemaVersion": 1, "catalogVersion": version, "entries": entries}
    except (KeyError, ValueError, TypeError, UnicodeError, RecursionError):
        raise ValueError("capability_catalog_unavailable") from None
