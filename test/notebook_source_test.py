import base64
import copy
import json
from pathlib import Path
import sys
import tempfile
import subprocess
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
from notebook_source import extract_notebook, output_limits
from visual_source_contract import valid_visual_map

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\nfixture").decode()


class NotebookSourceTests(unittest.TestCase):
    def extract(self, cells, limits=None):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "source.IPYNB"
            path.write_text(json.dumps({"nbformat": 4, "metadata": {"language_info": {"name": "julia"}}, "cells": cells}), encoding="utf-8")
            before = path.read_bytes()
            result = extract_notebook(path, limits)
            self.assertEqual(path.read_bytes(), before)
            return result

    def test_stored_content_locations_and_deduplicated_assets(self):
        text, mapping, files = self.extract([
            {"cell_type": "markdown", "source": "שלום ![figure](attachment:a.png)", "attachments": {"a.png": {"image/png": PNG}}},
            {"cell_type": "code", "id": "result", "source": "x = 1", "outputs": [
                {"output_type": "display_data", "data": {"image/png": PNG, "text/plain": "chart value 9"}}]},
        ])
        self.assertIn("```julia", text)
        self.assertIn("chart value 9", text)
        self.assertNotIn(PNG, text)
        self.assertEqual(len(files), 1)
        self.assertEqual(len(mapping["visualAssets"]), 1)
        self.assertEqual(len(mapping["visualAssets"][0]["occurrences"]), 2)
        self.assertTrue(valid_visual_map(mapping))
        for entry in mapping["entries"]:
            self.assertLessEqual(entry["parsedTextLineEnd"], len(text.splitlines()))

    def test_exhausted_total_keeps_markers_and_later_cells_images(self):
        text, mapping, files = self.extract([
            {"cell_type": "code", "source": "a", "outputs": [{"output_type": "stream", "text": "one\ntwo\nthree\n"}]},
            {"cell_type": "markdown", "source": "later explanation"},
            {"cell_type": "code", "source": "b", "outputs": [
                {"output_type": "display_data", "data": {"text/plain": "hidden\n", "image/png": PNG}}]},
        ], {"max_total_output_bytes": 4})
        self.assertIn("first 1 of 3 lines kept", text)
        self.assertIn("first 0 of 1 lines kept", text)
        self.assertIn("cell 3, output 1", text)
        self.assertNotIn("hidden", text)
        self.assertIn("later explanation", text)
        self.assertEqual(len(files), 1)
        self.assertEqual(len(mapping["outputTruncations"]), 2)

    def test_large_output_is_bounded_and_can_be_reextracted(self):
        cells = [{"cell_type": "code", "source": "never executed", "outputs": [{"output_type": "stream", "text": "log\n" * 200000}]}]
        text, mapping, _ = self.extract(cells)
        self.assertIn("first 2000 of 200000", text)
        self.assertLess(len(text), 10000)
        full, full_map, _ = self.extract(cells, {"max_output_lines": 200000, "max_output_bytes": 1000000})
        self.assertEqual(full_map["outputTruncations"], [])
        self.assertGreater(len(full), len(text))

    def test_cleared_outputs_are_not_invented_or_executed(self):
        text, mapping, _ = self.extract([{"cell_type": "code", "source": "raise RuntimeError('do not run')", "outputs": []}])
        self.assertIn("do not run", text)
        self.assertEqual(mapping["visualAssets"], [])
        self.assertEqual(mapping["outputTruncations"], [])

    def test_contract_rejects_forged_locations_paths_and_duplicate_ids(self):
        _, mapping, _ = self.extract([{"cell_type": "code", "source": "x", "outputs": [{"output_type": "display_data", "data": {"image/png": PNG}}]}])
        for mutate in (
            lambda m: m["entries"][0].update(unitIndex=2),
            lambda m: m["entries"][0].update(parsedTextLineStart=True),
            lambda m: m["visualAssets"][0].update(path="../../foreign.png"),
            lambda m: m["visualAssets"].append(copy.deepcopy(m["visualAssets"][0])),
        ):
            value = copy.deepcopy(mapping)
            mutate(value)
            self.assertFalse(valid_visual_map(value))

    def test_limits_and_active_only_output_fail_explicitly(self):
        for value in ({"unknown": 2}, {"max_output_lines": True}, {"max_output_bytes": 0}, {"max_total_output_bytes": 999999999}):
            with self.assertRaises(ValueError):
                output_limits(value)
        text, mapping, files = self.extract([
            {"cell_type": "markdown", "source": "Discuss base64, encoding ![x](data:image/gif;base64,R0lGODlh)"},
            {"cell_type": "code", "outputs": [
                {"output_type": "display_data", "data": {mime: value}} for mime, value in
                [("text/html", "<script>run()</script>"), ("application/json", {"a": 1}), ("text/latex", "x"),
                 ("application/vnd.jupyter.widget-view+json", {}), ("image/webp", "AAAA")]] + [{"output_type": "future"}]},
            {"cell_type": "markdown", "source": "later cell retained"}])
        self.assertIn("Discuss base64,", text)
        self.assertIn("later cell retained", text)
        self.assertNotIn("<script>", text)
        self.assertFalse(files)
        occurrences = [i for a in mapping["visualAssets"] for i in a["occurrences"]]
        self.assertEqual(len(occurrences), 7)
        self.assertTrue(all(i["review"]["status"] == "unresolved" for i in occurrences))
        self.assertTrue(valid_visual_map(mapping))

    def test_publication_reextract_limits_and_reserved_source_paths(self):
        script = Path(__file__).resolve().parents[1] / "resources/project-shell/tools/extract-source.py"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "sources/excluded").mkdir(parents=True)
            (root / ".editorlm/state").mkdir(parents=True)
            (root / ".editorlm/state/project-settings.json").write_text('{"layoutVersion":2}')
            original = json.dumps({"nbformat": 4, "cells": [{"cell_type": "code", "source": "x", "outputs": [{"output_type": "stream", "text": "one\ntwo\nthree\n"}]}]})
            (root / "sources/book.ipynb").write_text(original)
            (root / "sources/excluded/book.ipynb").write_text(original)
            from source_state import create_source_lifecycle, empty_source_registry
            import hashlib
            sha = hashlib.sha256((root / "sources/book.ipynb").read_bytes()).hexdigest()
            (root / ".editorlm/state/source-registry.json").write_text(json.dumps(dict(empty_source_registry(), sources={"sources/book.ipynb": dict(create_source_lifecycle(sha), sourceSha256=sha)})))
            def run(source, limit):
                return subprocess.run([sys.executable, str(script), "--project-root", str(root), "--source", source,
                                       "--notebook-output-limits", json.dumps({"max_output_lines": limit})], capture_output=True, text=True)
            first = run("sources/book.ipynb", 1)
            self.assertEqual(first.returncode, 0, first.stderr)
            registry_path = root / ".editorlm/state/source-registry.json"
            first_record = json.loads(registry_path.read_text())["sources"]["sources/book.ipynb"]
            first_text = root / first_record["lastProcessed"]["parsedTextPath"]
            self.assertIn("first 1 of 3", first_text.read_text())
            second = run("sources/book.ipynb", 10)
            self.assertEqual(second.returncode, 0, second.stderr)
            record = json.loads(registry_path.read_text())["sources"]["sources/book.ipynb"]
            self.assertNotEqual(record["lastProcessed"]["parsedTextPath"], str(first_text.relative_to(root)).replace("\\", "/"))
            self.assertIn("first 1 of 3", first_text.read_text())
            self.assertNotIn("truncated", (root / record["lastProcessed"]["parsedTextPath"]).read_text())
            self.assertEqual(record["lastProcessed"]["visualCoverage"]["occurrenceCount"], 0)
            failed = run("sources/book.ipynb", 0)
            self.assertNotEqual(failed.returncode, 0)
            failed_record = json.loads(registry_path.read_text())["sources"]["sources/book.ipynb"]
            self.assertEqual(failed_record["lastProcessed"], record["lastProcessed"])
            self.assertNotEqual(run("sources/excluded/book.ipynb", 10).returncode, 0)
            self.assertEqual((root / "sources/book.ipynb").read_text(), original)


if __name__ == "__main__":
    unittest.main()
