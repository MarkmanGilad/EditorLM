from __future__ import annotations

import base64
import json
import re
from urllib.parse import quote

from capability_store import catalog_response, VERSION_PATTERN


def version(value: str) -> tuple[int, int, int]:
    if not isinstance(value, str) or len(value) > 64 or not VERSION_PATTERN.fullmatch(value):
        raise ValueError("capability_manifest_invalid")
    parts = tuple(int(part) for part in value.split("."))
    if any(part > 9007199254740991 for part in parts):
        raise ValueError("capability_manifest_invalid")
    return parts


def asset_path(value: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 512 or re.search(r'[\\:<>"|?*%\x00-\x1f\x7f]', value):
        raise ValueError("capability_asset_path_invalid")
    for part in value.split("/"):
        if not part or part in {".", ".."} or part.endswith((".", " ")) or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", part, re.I):
            raise ValueError("capability_asset_path_invalid")
    return value


def resolve_releases(rows: object, requested: list[dict], client_version: str, os: str, arch: str) -> dict:
    entries = catalog_response(rows, include_linux=os == "linux", client_version=client_version)["entries"]
    catalog = {(entry["id"], entry["version"]): entry for entry in entries}
    decoded = {key: json.loads(base64.b64decode(entry["envelope"]["payloadBase64"])) for key, entry in catalog.items()}
    selected, visiting, complete, result = {}, set(), set(), []
    client = version(client_version)

    def compatible(payload):
        return version(payload["minimumClientVersion"]) <= client and {"os": os, "arch": arch} in payload["targets"]

    def visit(identity, exact=None):
        if exact is None:
            candidates = [key for key, entry in catalog.items() if key[0] == identity and entry["releaseStatus"] == "published" and compatible(decoded[key])]
            if not candidates:
                raise ValueError("capability_release_unavailable")
            exact = max(candidates, key=lambda key: version(key[1]))[1]
        if identity in selected and selected[identity] != exact:
            raise ValueError("capability_dependency_conflict")
        if identity in visiting:
            raise ValueError("capability_dependency_cycle")
        if identity in complete:
            return
        if len(selected) >= 100:
            raise ValueError("capability_dependency_limit")
        key = identity, exact
        if key not in catalog:
            raise ValueError("capability_dependency_missing")
        payload = decoded[key]
        if not compatible(payload):
            raise ValueError("capability_target_incompatible")
        selected[identity] = exact
        visiting.add(identity)
        dependencies = payload["dependencies"]
        if not isinstance(dependencies, list) or len(dependencies) > 100:
            raise ValueError("capability_manifest_invalid")
        for dependency in dependencies:
            visit(dependency["id"], dependency["version"])
        visiting.remove(identity)
        complete.add(identity)
        result.append(catalog[key])

    try:
        for request in requested:
            visit(request["id"], request.get("version"))
        downloads, total = [], 0
        for entry in result:
            assets = decoded[(entry["id"], entry["version"])]["assets"]
            if not isinstance(assets, list) or len(assets) > 10000:
                raise ValueError("capability_manifest_invalid")
            for asset in assets:
                path = asset_path(asset["path"])
                size = asset["size"]
                if type(size) is not int or size < 0 or not re.fullmatch(r"[a-f0-9]{64}", asset["sha256"]):
                    raise ValueError("capability_manifest_invalid")
                total += size
                if total > 9007199254740991:
                    raise ValueError("capability_manifest_invalid")
                downloads.append({"id": entry["id"], "version": entry["version"], **asset,
                                  "relativeUrl": f"/v1/capabilities/assets/{entry['id']}/{entry['version']}/{quote(path, safe='/')}"})
        return {"schemaVersion": 1, "releases": result, "downloads": downloads, "totalBytes": total}
    except (KeyError, TypeError, RecursionError):
        raise ValueError("capability_manifest_invalid") from None
