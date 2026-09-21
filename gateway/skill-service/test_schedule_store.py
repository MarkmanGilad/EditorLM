from pathlib import Path
import hashlib
import html
import re
import unittest

from schedule_store import ScheduleStore, node_at


class ScheduleStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(__file__).resolve().parent
        self.store = ScheduleStore(self.root / "law")

    def test_all_navigation_pages_link_to_full_provisions_and_originals(self):
        chapters, cursor = [], None
        while True:
            result = self.store.lookup(action="list_chapters", limit=3, cursor=cursor)
            page = result['navigation']
            self.assertNotIn('structuredInterpretation', result)
            self.assertEqual(page['offset'], len(chapters))
            chapters.extend(page['items'])
            cursor = page['nextCursor']
            self.assertEqual(page['complete'], cursor is None)
            if cursor is None:
                break
        self.assertEqual([c['chapter'] for c in chapters], list(self.store.chapter_descriptions))
        for chapter in chapters:
            self.assertEqual(chapter['description'], self.store.chapter_descriptions[chapter['chapter']])
            items, cursor = [], None
            while True:
                page = self.store.lookup(action='list_sections', chapter=chapter['chapter'], limit=7, cursor=cursor)['navigation']
                self.assertEqual(page['offset'], len(items))
                items.extend(page['items'])
                cursor = page['nextCursor']
                if cursor is None:
                    self.assertEqual(page['total'], len(items))
                    break
            ids = {item['navigationId'] for item in items}
            self.assertEqual(len(ids), len(items))
            for item in items:
                self.assertEqual(set(item), {'navigationId', 'parentNavigationId', 'title', 'childNavigationIds', 'provisionIds', 'headingOnly'})
                self.assertEqual(item['title'], node_at(self.store.navigation, item['navigationId'])['שם הסעיף'])
                self.assertTrue(set(item['childNavigationIds']) <= ids)
                self.assertIn(item['parentNavigationId'], ids | {chapter['chapter']})
                if item['headingOnly']:
                    self.assertNotIn(item['navigationId'], item['provisionIds'])
                for provision_id in item['provisionIds']:
                    self.assertIn(provision_id, self.store.provision_ids)
                    full = self.store.lookup(provision_id=provision_id, view='both')
                    self.assertEqual(full['structuredInterpretation']['results'][0]['provisionId'], provision_id)
                    self.assertIn('startAnchor', full['sourceLocator'])

    def test_navigation_cursor_is_bound_to_dataset_action_and_chapter(self):
        cursor = self.store.lookup(action='list_chapters', limit=1)['navigation']['nextCursor']
        with self.assertRaisesRegex(ValueError, 'navigation_cursor_stale'):
            self.store.lookup(action='list_sections', chapter=next(iter(self.store.navigation)), cursor=cursor)
        self.store._navigation_revision = 'changed'
        with self.assertRaisesRegex(ValueError, 'navigation_cursor_stale'):
            self.store.lookup(action='list_chapters', cursor=cursor)
        for args in [{'action': 'list_sections'}, {'action': 'list_chapters', 'query': 'anything'},
                     {'action': 'list_chapters', 'view': 'source'}, {'action': 'list_chapters', 'limit': 21}]:
            with self.assertRaises(ValueError):
                self.store.lookup(**args)

    def test_missing_navigation_mapping_fails_closed(self):
        self.store.source_locators.pop(next(iter(self.store.provision_ids)))
        with self.assertRaisesRegex(RuntimeError, 'schedule_navigation_invalid'):
            self.store._prepare_navigation()

    def test_search_uses_server_data_and_returns_diabetes(self) -> None:
        result = self.store.lookup(query="סוכרת", limit=3, view="structured")
        diabetes = next(item for item in result["structuredInterpretation"]["results"] if item["provisionId"] == "פרק ראשון-4")
        self.assertEqual(diabetes["title"], "סוכרת")
        self.assertGreater(len(diabetes["conditions"]), 0)

    def test_source_view_returns_only_the_requested_server_locator(self) -> None:
        result = self.store.lookup(provision_id="פרק ראשון-4", view="source")
        self.assertNotIn("structuredInterpretation", result)
        self.assertEqual(result["sourceLocator"]["startAnchor"], "Seif51")
        self.assertTrue(result["sourceSha256"])

    def test_parent_anatomy_finds_unique_retrievable_child_provisions(self) -> None:
        for query in ("ברך", "אי יציבות", "כיפוף", "יישור", "כתף", "סוכרת"):
            with self.subTest(query=query):
                results = self.store.lookup(query=query, limit=20)["structuredInterpretation"]["results"]
                self.assertTrue(results)
                ids = [item["provisionId"] for item in results]
                self.assertEqual(len(ids), len(set(ids)))
                for provision_id in ids:
                    self.assertIn("sourceLocator", self.store.lookup(provision_id=provision_id, view="both"))
                if query == "ברך":
                    self.assertTrue(any(item.startswith("פרק חמישי-48-2-") for item in ids))

    def test_anatomy_search_respects_chapter_filter_and_limit(self) -> None:
        results = self.store.lookup(query="ברך", chapter="פרק חמישי", limit=2)["structuredInterpretation"]["results"]
        self.assertEqual(len(results), 2)
        self.assertTrue(all(item["chapter"] == "פרק חמישי" for item in results))

    def test_every_provision_id_has_a_digest_checked_html_range(self) -> None:
        source = (self.root.parent.parent / "resources" / "Law" / "DisabilityStatue.html").read_text(encoding="utf-8")
        self.assertEqual(set(self.store.source_locators), self.store.provision_ids)
        checked_ranges: set[tuple[str, str | None]] = set()
        for locator in self.store.source_locators.values():
            key = (locator["startAnchor"], locator.get("endAnchor"))
            if key in checked_ranges:
                continue
            checked_ranges.add(key)
            fragment = anchored_fragment(source, *key)
            self.assertEqual(hashlib.sha256(fragment.encode("utf-8")).hexdigest(), locator["fragmentSha256"])

    def test_all_five_original_json_files_are_server_assets(self) -> None:
        expected = {
            "editorlm_manifest.json",
            "chapter_description.json",
            "statute_no_disability.json",
            "para_ids.json",
            "statute_dict.json",
        }
        self.assertTrue(expected.issubset({path.name for path in (self.root / "law").glob("*.json")}))

    def test_sampled_html_provisions_match_their_structured_json_candidates(self) -> None:
        source = (self.root.parent.parent / "resources" / "Law" / "DisabilityStatue.html").read_text(encoding="utf-8")
        samples = (
            "פרק ראשון-4",
            "פרק ראשון-6",
            "פרק חמישי-37-1",
            "פרק שביעי-69-1",
            "פרק תשיעי-75-1",
        )
        for provision_id in samples:
            with self.subTest(provision_id=provision_id):
                result = self.store.lookup(provision_id=provision_id, view="both")
                locator = result["sourceLocator"]
                fragment = anchored_fragment(source, locator["startAnchor"], locator.get("endAnchor"))
                self.assertEqual(hashlib.sha256(fragment.encode("utf-8")).hexdigest(), locator["fragmentSha256"])
                source_text = readable_text(fragment)
                structured = result["structuredInterpretation"]["results"][0]
                title_words = [word for word in re.split(r"\W+", structured["title"]) if len(word) >= 3]
                self.assertTrue(any(word in source_text for word in title_words), f"title mismatch for {provision_id}")
                percentages = {
                    re.sub(r"\s+", "", str(condition["disability"]).replace("%", ""))
                    for condition in structured["conditions"]
                    if condition["disability"] is not None
                }
                compact_source = re.sub(r"\s+", "", source_text)
                numeric_percentages = {value for value in percentages if re.fullmatch(r"\d+(?:\.\d+)?", value)}
                self.assertTrue(any(f"{value}%" in compact_source for value in numeric_percentages), f"percentage mismatch for {provision_id}")


def anchored_fragment(source: str, start_anchor: str, end_anchor: str | None) -> str:
    start = re.search(fr'<a\s+name="{re.escape(start_anchor)}"[^>]*>.*?</a>', source, re.IGNORECASE | re.DOTALL)
    if start is None:
        raise AssertionError(f"missing source anchor {start_anchor}")
    if not end_anchor:
        return source[start.start():]
    end = re.search(fr'<a\s+name="{re.escape(end_anchor)}"[^>]*>.*?</a>', source[start.end():], re.IGNORECASE | re.DOTALL)
    if end is None:
        raise AssertionError(f"missing source anchor {end_anchor}")
    return source[start.start():start.end() + end.start()]


def readable_text(fragment: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", fragment)).split())


if __name__ == "__main__":
    unittest.main()
