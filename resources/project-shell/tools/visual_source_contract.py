"""Shared slide/cell location and visual-asset contract (no rendering or execution)."""
import hashlib
import re

SCHEMA_VERSION = 5
HEX = re.compile(r"^[0-9a-f]{64}$")
MIMES = {"image/png": "png", "image/jpeg": "jpg", "image/svg+xml": "svg"}


def positive(value):
    return type(value) is int and 0 < value <= 9007199254740991


def valid_visual_map(value):
    if not isinstance(value, dict) or value.get("schemaVersion") != SCHEMA_VERSION:
        return False
    kind = {"pptx": "slide", "notebook": "cell"}.get(value.get("format"))
    if kind is None:
        return False
    count = value.get("slideCount" if kind == "slide" else "cellCount")
    if type(count) is not int or count < 0 or count > 9007199254740991:
        return False
    entries, assets = value.get("entries"), value.get("visualAssets")
    if not isinstance(entries, list) or not isinstance(assets, list):
        return False
    def location(item):
        return (isinstance(item, dict) and item.get("unitKind") == kind
                and positive(item.get("unitIndex")) and item["unitIndex"] <= count
                and isinstance(item.get("elementId"), str) and 0 < len(item["elementId"]) <= 512
                and isinstance(item.get("sourceLocation"), str)
                and (item["sourceLocation"] == f"{kind}[{item['unitIndex']}]"
                     or item["sourceLocation"].startswith(f"{kind}[{item['unitIndex']}]/"))
                and ("outputIndex" not in item or positive(item["outputIndex"])))
    for entry in entries:
        if (not location(entry) or not positive(entry.get("parsedTextLineStart"))
                or not positive(entry.get("parsedTextLineEnd"))
                or entry["parsedTextLineEnd"] < entry["parsedTextLineStart"]):
            return False
    ids, occurrences = set(), set()
    for asset in assets:
        if not isinstance(asset, dict):
            return False
        digest = asset.get("sha256")
        if not isinstance(digest, str) or not HEX.fullmatch(digest):
            return False
        if asset.get("id") != "asset-" + digest or asset["id"] in ids:
            return False
        ids.add(asset["id"])
        mime = asset.get("mimeType")
        render_only = asset.get("renderOnly") is True
        if render_only:
            if mime != ("application/xml" if kind == "slide" else "application/json") or "path" in asset:
                return False
        elif mime not in MIMES or asset.get("path") != f"images/{digest}.{MIMES[mime]}":
            return False
        if not positive(asset.get("sizeBytes")) or not isinstance(asset.get("occurrences"), list) or not asset["occurrences"]:
            return False
        for item in asset["occurrences"]:
            if not location(item) or item["elementId"] in occurrences:
                return False
            occurrences.add(item["elementId"])
    return True


class VisualAssets:
    """Deduplicate bytes, never occurrence-specific review decisions."""
    def __init__(self):
        self.records = {}
        self.files = {}

    def add(self, data, mime, location):
        if mime not in MIMES or not isinstance(data, bytes) or not data:
            raise ValueError("Invalid visual asset.")
        digest = hashlib.sha256(data).hexdigest()
        relative = f"images/{digest}.{MIMES[mime]}"
        existing = self.records.get(digest)
        if existing and existing["mimeType"] != mime:
            raise ValueError("Visual asset MIME conflict.")
        if not existing:
            self.records[digest] = {"id": "asset-" + digest, "sha256": digest,
                                    "mimeType": mime, "path": relative,
                                    "sizeBytes": len(data), "occurrences": []}
            self.files[relative] = data
        self.records[digest]["occurrences"].append(dict(location))
        return f"[image: {relative}]"

    def unsupported(self, payload, location, reason):
        """A bounded marker/queue entry, never active content or an image path."""
        import json
        data = json.dumps(payload, sort_keys=True, ensure_ascii=True).encode("utf-8")
        digest = hashlib.sha256(data).hexdigest()
        if digest not in self.records:
            self.records[digest] = {"id": "asset-" + digest, "sha256": digest,
                "mimeType": "application/json", "renderOnly": True, "sizeBytes": len(data), "occurrences": []}
        self.records[digest]["occurrences"].append({**location, "reason": reason,
            "review": {"status": "unresolved", "note": reason}})
        return "[unsupported output: " + reason + "; asset-" + digest + "]"

    def candidate(self, xml_bytes, location, reason):
        """A source XML element requiring slide rendering; no imaginary image file."""
        digest = hashlib.sha256(xml_bytes).hexdigest()
        if digest not in self.records:
            self.records[digest] = {"id": "asset-" + digest, "sha256": digest, "mimeType": "application/xml",
                                    "renderOnly": True, "sizeBytes": len(xml_bytes), "occurrences": []}
        self.records[digest]["occurrences"].append({**location, "reason": reason})
        return "[visual: asset-" + digest + "]"


def visual_coverage_complete(record):
    if record.get("format") not in ("pptx", "notebook"):
        return True
    p = record.get("lastProcessed") or {}
    c = p.get("visualCoverage") or {}
    return bool(c and c.get("sourceSha256") == record.get("sourceSha256")
                and c.get("canonicalTextSha256") == p.get("canonicalTextSha256")
                and c.get("locationMapSha256") == p.get("locationMapSha256")
                and isinstance(c.get("locationMapSha256"), str) and HEX.fullmatch(c["locationMapSha256"])
                and type(c.get("occurrenceCount")) is int and 0 <= c["occurrenceCount"] <= 9007199254740991
                and type(c.get("resolvedCount")) is int and c["resolvedCount"] == c["occurrenceCount"]
                and type(c.get("pendingCount")) is int and c["pendingCount"] == 0
                and type(c.get("unresolvedCount")) is int and c["unresolvedCount"] == 0)
