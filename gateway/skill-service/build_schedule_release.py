from __future__ import annotations

import hashlib
import html
import json
import re
import unicodedata
from pathlib import Path


ROOT = Path(__file__).resolve().parent
LAW_ROOT = ROOT / "law"
SOURCE_PATH = ROOT.parent.parent / "resources" / "Law" / "DisabilityStatue.html"
ANCHOR_LINK = re.compile(r'<a\s+href="[^"]*#(?P<anchor>Seif\d+)"\s+title="(?P<title>[^"]+)"', re.IGNORECASE)
ANCHOR_TAG = r'<a\s+name="{anchor}"[^>]*>.*?</a>'


def main() -> None:
    source = SOURCE_PATH.read_text(encoding="utf-8")
    full = read_json(LAW_ROOT / "statute_dict.json")
    provision_ids = read_json(LAW_ROOT / "para_ids.json")
    title_anchors: dict[str, str] = {}
    for match in ANCHOR_LINK.finditer(source):
        title_anchors.setdefault(normalize_title(html.unescape(match.group("title"))), match.group("anchor"))

    parent_anchors: dict[str, str] = {}
    ordered_parents: list[str] = []
    for chapter, chapter_node in full.items():
        for number, provision in chapter_node.items():
            if number in {"שם הסעיף", "הערה"} or not isinstance(provision, dict):
                continue
            title = provision.get("שם הסעיף")
            if not isinstance(title, str):
                raise RuntimeError(f"Missing title for {chapter}-{number}")
            anchor = resolve_anchor(title_anchors, title)
            if anchor is None:
                if not ordered_parents:
                    raise RuntimeError(f"Could not map first source title: {title}")
                # Inserted provisions are sometimes absent from the saved HTML's
                # table of contents. They remain inside the preceding anchored
                # provision and therefore deliberately share its source range.
                anchor = parent_anchors[ordered_parents[-1]]
            parent_id = f"{chapter}-{number}"
            parent_anchors[parent_id] = anchor
            ordered_parents.append(parent_id)

    locator_records: dict[str, dict[str, str]] = {}
    for index, parent_id in enumerate(ordered_parents):
        anchor = parent_anchors[parent_id]
        end_anchor = next((parent_anchors[item] for item in ordered_parents[index + 1:]
                           if parent_anchors[item] != anchor), "")
        fragment = source_fragment(source, anchor, end_anchor or None)
        record = {
            "sourceProvisionId": parent_id,
            "startAnchor": anchor,
            "fragmentSha256": hashlib.sha256(fragment.encode("utf-8")).hexdigest(),
        }
        if end_anchor:
            record["endAnchor"] = end_anchor
        for provision_id in provision_ids:
            if provision_id == parent_id or provision_id.startswith(f"{parent_id}-"):
                locator_records[provision_id] = record

    missing = sorted(set(provision_ids) - set(locator_records))
    if missing:
        raise RuntimeError(f"No source locator for {len(missing)} provision IDs: {missing[:5]}")

    (LAW_ROOT / "source_locators.json").write_text(
        json.dumps(locator_records, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    manifest_path = LAW_ROOT / "editorlm_manifest.json"
    manifest = read_json(manifest_path)
    manifest.update({
        "datasetVersion": "1.0.0",
        "minimumClientVersion": "1.4.0",
        "sourceVersion": "2026-04-15",
        "sourceSha256": hashlib.sha256(SOURCE_PATH.read_bytes()).hexdigest(),
        "sourceFile": "DisabilityStatue.html",
        "locatorFile": "source_locators.json",
    })
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def resolve_anchor(title_anchors: dict[str, str], title: str) -> str | None:
    normalized = normalize_title(title)
    if normalized in title_anchors:
        return title_anchors[normalized]
    candidates = [(candidate, anchor) for candidate, anchor in title_anchors.items()
                  if candidate.startswith(normalized) or normalized.startswith(candidate)]
    if len(candidates) == 1:
        return candidates[0][1]
    return None


def normalize_title(value: str) -> str:
    value = "".join(character for character in unicodedata.normalize("NFKC", value)
                    if unicodedata.category(character) != "Cf")
    return " ".join(value.replace("–", "-").replace("־", "-").split()).strip(" .")


def source_fragment(source: str, start_anchor: str, end_anchor: str | None) -> str:
    start = re.search(ANCHOR_TAG.format(anchor=re.escape(start_anchor)), source, re.IGNORECASE | re.DOTALL)
    if not start:
        raise RuntimeError(f"Missing source anchor: {start_anchor}")
    if not end_anchor:
        return source[start.start():]
    end = re.search(ANCHOR_TAG.format(anchor=re.escape(end_anchor)), source[start.end():], re.IGNORECASE | re.DOTALL)
    if not end:
        raise RuntimeError(f"Missing source end anchor: {end_anchor}")
    return source[start.start():start.end() + end.start()]


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
