from __future__ import annotations

import base64
import hashlib
import json
import re
import unicodedata
from pathlib import Path
from typing import Any

import tiktoken


class ScheduleStore:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.manifest = self._read("editorlm_manifest.json")
        self.navigation = self._read("statute_no_disability.json")
        self.chapter_descriptions = self._read("chapter_description.json")
        self.full = self._read("statute_dict.json")
        self.provision_ids = set(self._read("para_ids.json"))
        self.source_locators = self._read("source_locators.json")
        self._prepare_navigation()

    def lookup(
        self,
        *,
        query: str | None = None,
        chapter: str | None = None,
        provision_id: str | None = None,
        limit: int = 8,
        view: str = "structured",
        action: str = "lookup",
        cursor: str | None = None,
    ) -> dict[str, Any]:
        query = (query or "").strip()
        provision_id = (provision_id or "").strip() or None
        chapter = (chapter or "").strip() or None
        if len(query) > 500 or (chapter and len(chapter) > 200) or (provision_id and len(provision_id) > 500):
            raise ValueError("invalid_request")
        if view not in {"structured", "source", "both"}:
            raise ValueError("invalid_view")
        if action not in {"lookup", "list_chapters", "list_sections"}:
            raise ValueError("invalid_action")
        if action != "lookup":
            if query or provision_id or view != "structured":
                raise ValueError("navigation_request_conflict")
            return self._list_navigation(action, chapter, cursor, limit)
        if cursor is not None:
            raise ValueError("navigation_cursor_only")
        if not query and not provision_id:
            raise ValueError("query_or_provision_id_required")
        if view in {"source", "both"} and not provision_id:
            raise ValueError("source_view_requires_provision_id")
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1 or limit > 20:
            raise ValueError("invalid_limit")
        if chapter and chapter not in self.navigation:
            raise ValueError("invalid_chapter")

        result: dict[str, Any] = {
            "view": view,
            "datasetVersion": self.manifest["datasetVersion"],
            "sourceVersion": self.manifest["sourceVersion"],
            "sourceSha256": self.manifest["sourceSha256"],
            "currencyWarning": self.manifest["currency"],
        }
        if view in {"structured", "both"}:
            results = ([self._result_for_id(provision_id)] if provision_id
                       else [self._result_for_id(item["provisionId"])
                             for item in self._search_candidates(query, chapter, limit)])
            seen: set[str] = set()
            result["structuredInterpretation"] = {
                "scope": self.manifest["scope"],
                "currency": self.manifest["currency"],
                "sourceFiles": self.manifest["sourceFiles"],
                "results": [item for item in results
                            if item["provisionId"] not in seen and not seen.add(item["provisionId"])],
            }
        if view in {"source", "both"}:
            locator = self.source_locators.get(provision_id)
            if not isinstance(locator, dict):
                raise KeyError("source_locator_not_found")
            result["sourceLocator"] = locator
        return result

    def _prepare_navigation(self) -> None:
        if not all(isinstance(value, dict) for value in (self.navigation, self.chapter_descriptions, self.full, self.source_locators)):
            raise RuntimeError("schedule_navigation_invalid")
        if set(self.navigation) != set(self.chapter_descriptions):
            raise RuntimeError("schedule_navigation_invalid")
        if any(node_at(self.full, provision_id) is None or provision_id not in self.source_locators
               for provision_id in self.provision_ids):
            raise RuntimeError("schedule_navigation_invalid")
        self._chapter_items = []
        self._section_items = {}
        for chapter, node in self.navigation.items():
            description = self.chapter_descriptions[chapter]
            if not isinstance(description, str) or not description:
                raise RuntimeError("schedule_navigation_invalid")
            self._chapter_items.append({"chapter": chapter, "navigationId": chapter,
                                        "title": node_title(node), "description": description})
            items = []
            for current, path in visit(node, [chapter]):
                if len(path) == 1:
                    continue
                navigation_id = "-".join(path)
                children = ["-".join([*path, key]) for key, value in current.items()
                            if key not in {"שם הסעיף", "נכות", "הערה"} and isinstance(value, dict)]
                targets = ([navigation_id] if navigation_id in self.provision_ids
                           else sorted(p for p in self.provision_ids if p.startswith(navigation_id + "-")))
                if not targets or not isinstance(current.get("שם הסעיף"), str):
                    raise RuntimeError("schedule_navigation_invalid")
                # Only the percentage-free navigation title is exposed. Heading
                # IDs remain navigation IDs; retrieval uses explicit targets.
                items.append({"navigationId": navigation_id, "parentNavigationId": "-".join(path[:-1]),
                              "title": node_title(current), "childNavigationIds": children,
                              "provisionIds": targets, "headingOnly": navigation_id not in self.provision_ids})
            self._section_items[chapter] = items
        encoder = tiktoken.get_encoding("o200k_base")
        self._navigation_costs = {}
        for item in self._chapter_items + [item for values in self._section_items.values() for item in values]:
            serialized = json.dumps(item, ensure_ascii=False)
            cost = max(len(encoder.encode_ordinary(serialized)), (len(serialized.encode()) + 3) // 4) + 64
            if cost > 7_500:
                raise RuntimeError("schedule_navigation_item_too_large")
            self._navigation_costs[item["navigationId"]] = cost
        self._navigation_revision = hashlib.sha256(json.dumps(
            [self.manifest["datasetVersion"], self._chapter_items, self._section_items],
            ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def _list_navigation(self, action: str, chapter: str | None, cursor: str | None, limit: int) -> dict:
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 20:
            raise ValueError("invalid_limit")
        if (action == "list_chapters" and chapter) or (action == "list_sections" and chapter not in self._section_items):
            raise ValueError("invalid_chapter")
        items = self._chapter_items if action == "list_chapters" else self._section_items[chapter]
        offset = 0
        if cursor is not None:
            try:
                if len(cursor) > 4096:
                    raise ValueError()
                binding = json.loads(base64.urlsafe_b64decode(cursor.encode()))
                if binding[:3] != [self._navigation_revision, action, chapter] or len(binding) != 4:
                    raise ValueError()
                offset = binding[3]
                if not isinstance(offset, int) or isinstance(offset, bool) or not 0 <= offset < len(items):
                    raise ValueError()
            except (ValueError, TypeError, IndexError, UnicodeError):
                raise ValueError("navigation_cursor_stale") from None
        page, cost = [], 0
        for item in items[offset:offset + limit]:
            next_cost = self._navigation_costs[item["navigationId"]]
            if cost + next_cost > 7_500:
                break
            page.append(item)
            cost += next_cost
        next_offset = offset + len(page)
        continuation = (base64.urlsafe_b64encode(json.dumps(
            [self._navigation_revision, action, chapter, next_offset], ensure_ascii=False).encode()).decode()
            if next_offset < len(items) else None)
        return {"action": action, "view": "structured", "datasetVersion": self.manifest["datasetVersion"],
                "sourceVersion": self.manifest["sourceVersion"], "sourceSha256": self.manifest["sourceSha256"],
                "currencyWarning": self.manifest["currency"],
                "navigation": {"chapter": chapter, "items": page, "total": len(items),
                               "offset": offset, "nextCursor": continuation, "complete": continuation is None}}

    def _search_candidates(self, query: str, chapter_filter: str | None, limit: int) -> list[dict[str, Any]]:
        normalized_query = normalize(query)
        if not normalized_query:
            raise ValueError("invalid_query")
        candidates: list[dict[str, Any]] = []
        for provision_id in sorted(self.provision_ids):
            path = provision_id.split("-")
            chapter = path[0]
            if chapter_filter and chapter != chapter_filter:
                continue
            titles = [node_title(node_at(self.full, "-".join(path[:length])) or {})
                      for length in range(1, len(path) + 1)]
            text = f"{' '.join(titles)} {' '.join(path)}"
            direct_score = match_score(normalized_query, normalize(text))
            chapter_score = match_score(normalized_query, normalize(self.chapter_descriptions.get(chapter, "")))
            score = direct_score * 10 + chapter_score
            if score:
                candidates.append({"provisionId": provision_id, "text": text, "score": score})
        candidates.sort(key=lambda item: (-item["score"], item["text"]))
        return candidates[:limit]

    def _result_for_id(self, provision_id: str | None) -> dict[str, Any]:
        if not provision_id:
            raise KeyError("provision_not_found")
        node = node_at(self.full, provision_id)
        if node is None:
            raise KeyError("provision_not_found")
        path = provision_id.split("-")
        chapter = path[0]
        return {
            "provisionId": provision_id,
            "chapter": chapter,
            "chapterDescription": self.chapter_descriptions.get(chapter, ""),
            "title": node_title(node),
            "path": path,
            "conditions": flatten_conditions(node, path),
            "provision": node,
        }

    def _read(self, name: str):
        return json.loads((self.root / name).read_text(encoding="utf-8"))


def visit(node: Any, path: list[str]):
    if not isinstance(node, dict):
        return
    yield node, path
    for key, child in node.items():
        if key not in {"שם הסעיף", "נכות", "הערה"}:
            yield from visit(child, [*path, key])


def flatten_conditions(node: dict[str, Any], path: list[str]) -> list[dict[str, Any]]:
    values = []
    for current, current_path in visit(node, path):
        if "נכות" in current:
            disability = current["נכות"]
            values.append({
                "provisionId": "-".join(current_path),
                "text": node_title(current),
                "disability": disability if isinstance(disability, (str, int, float)) and not isinstance(disability, bool) else None,
            })
    return values


def nearest_provision_id(path: list[str], provision_ids: set[str]) -> str | None:
    for length in range(len(path), 0, -1):
        candidate = "-".join(path[:length])
        if candidate in provision_ids:
            return candidate
    return None


def node_at(tree: dict[str, Any], provision_id: str) -> dict[str, Any] | None:
    current: Any = tree
    for part in provision_id.split("-"):
        if not isinstance(current, dict) or part not in current:
            return None
        current = current[part]
    return current if isinstance(current, dict) else None


def node_title(node: dict[str, Any]) -> str:
    title = node.get("שם הסעיף")
    return title if isinstance(title, str) else ""


def normalize(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value)
    without_marks = "".join(character for character in decomposed
                            if not ("\u0591" <= character <= "\u05c7"))
    return " ".join(re.sub(r"[^\w]+", " ", without_marks.lower(), flags=re.UNICODE).split())


def match_score(query: str, text: str) -> int:
    if text == query:
        return 3
    if query in text:
        return 2
    return 1 if any(part.startswith(query) for part in text.split(" ")) else 0
