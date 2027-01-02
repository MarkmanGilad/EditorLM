"""Synthetic provider responses. These test routing and reconstruction, never OCR accuracy."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

from PIL import Image

TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
import azure_ocr
from azure_ocr_layout import handwriting_quality, reconstruct
from source_state import create_source_lifecycle, empty_source_registry

spec = importlib.util.spec_from_file_location("language_ocr", TOOLS / "ocr-source.py")
ocr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ocr)

PRINT = {
    "ara": ("ar", "تَفَاصِيلُ التَّقْرِيرِ والشُّرُوحُ المُرْفَقَةُ", "نِسْبَة"),
    "eng": ("en", "Annual report with the figures for each quarter", "rate"),
    "spa": ("es", "¿Cuál es el importe del último trimestre?", "í"),
    "fra": ("fr", "État détaillé des résultats du dernier trimestre", "é"),
    "heb": ("he", "סיכום הדוח השנתי ובו הנתונים לכל רבעון בנפרד", "שִׁעוּר"),
}


def line(text, x=1, y=1, w=6):
    return dict(content=text, polygon=[x, y, x+w, y, x+w, y+.3, x, y+.3])


def page(lines, number=1):
    return dict(pageNumber=number, width=8, height=10, unit="inch", angle=0, lines=lines, words=[])


class MultilingualOcrTests(unittest.TestCase):
    def test_hints_remain_independent_of_automatic_detection(self):
        for hint, (code, _, _) in PRINT.items():
            self.assertEqual(azure_ocr.language_selection(hint)["locale"], code)
        for hint in ("rus", "deu", "chi_sim", "chi_tra", "ukr"):
            self.assertTrue(azure_ocr.language_selection(hint)["locale"])
        for hint in ("auto", "eng+heb", "ara+fra+spa"):
            self.assertIsNone(azure_ocr.language_selection(hint)["locale"])
        with self.assertRaisesRegex(ValueError, "language_unsupported"):
            azure_ocr.language_selection("auto+ara")

    def test_letters_and_digits_count_once_and_marks_alone_do_not(self):
        for token in ("إِ", "É", "ñ", "عربي", "٧", "6", "א", "字", "هُوَ"):
            self.assertTrue(ocr.is_content_token(token), token)
        for token in ("٪", "؟", "؛", "ُ", "ּ", "ـ", "", "\u0301", "،", "¡!"):
            self.assertFalse(ocr.is_content_token(token), token)
        for _, title, _ in PRINT.values():
            self.assertTrue(ocr.selectable_is_usable(title + " " + title))
        for text in ("ق" + "َ" * 100, "\u0301" * 50, "ـ" * 100):
            self.assertFalse(ocr.selectable_is_usable(text))

    def test_reconstruction_of_100_print_and_20_mixed_responses_preserves_numeric_cells(self):
        values = ("−12.5%", "١٬٢٣٤٫٥٠", "١٩٪", "03/04/2027", "USD 1,234.50")
        for i in range(20):
            for code, title, _ in [*PRINT.values(), ("mixed", "تقرير ٢٠٢٧ — סעיף 3 (USD 1,234.50)", "")]:
                with self.subTest(code=code, case=i):
                    value = values[i % len(values)]
                    number = i + 1
                    raw = page([line(title), line(value, 5, 2, 2), line(str(number), 1, 2, 1)], number)
                    if i % 2:
                        raw["lines"].reverse()
                    result = reconstruct(raw)
                    self.assertEqual(result["rows"][0][0]["text"], title)
                    self.assertEqual([cell["text"] for cell in result["rows"][1]], [str(number), value])
                    self.assertIn("layout-association-review", result["reviewReasons"])
                    for row in result["rows"]:
                        for cell in row:
                            provider = raw["lines"][cell["lineIndex"]]
                            self.assertEqual(cell["polygon"], provider["polygon"])
                            self.assertEqual(cell["text"], provider["content"])

    def test_handwriting_25_responses_keep_thresholds_and_global_provider_offsets(self):
        for code, _, token in PRINT.values():
            for count, weak, expected in ((2, 2, False), (3, 2, True), (5, 1, False), (10, 2, False), (9, 2, True)):
                with self.subTest(code=code, count=count, weak=weak):
                    words = [dict(content=token, confidence=.69 if i < weak else .99,
                                  span=dict(offset=1003+i*12, length=2)) for i in range(count)]
                    words += [dict(content=mark, confidence=.1, span=dict(offset=1005, length=1))
                              for mark in ("!", "،", "ּ", "\u0301", "ـ")]
                    words.append(dict(content=token, confidence=.1, span=dict(offset=5000, length=2)))
                    styles = [dict(isHandwritten=True, confidence=.94, spans=[dict(offset=1003, length=count*12)])]
                    result = handwriting_quality(dict(words=words), styles + styles)
                    self.assertEqual(result["contentTokenCount"], count)
                    self.assertEqual(result["lowContentTokenCount"], weak)
                    self.assertEqual(result["reviewRequired"], expected)

    def test_prose_columns_follow_strong_letters_but_never_reverse_lines(self):
        for code, title, _ in PRINT.values():
            with self.subTest(code=code):
                lines = [line("2027")]
                for i in range(3):
                    lines.extend([line(f"{title} ٠٠٠{i}", .2, 2+i, 3), line(f"{title} USD {i}", 4.5, 2+i, 3)])
                result = reconstruct(page(lines))
                rtl = code in ("ar", "he")
                self.assertIn("layout-column-order-review", result["reviewReasons"])
                self.assertTrue(result["text"].startswith("2027\n"))
                self.assertEqual(result["text"].index("٠٠٠0") > result["text"].index("USD 0"), rtl)
                for item in lines:
                    self.assertEqual(result["text"].count(item["content"]), 1)

    def test_incompatible_provider_span_units_never_cut_a_cluster(self):
        value = "نِسْبَة ١٩٪"
        for size in (7, len(value)):
            raw = page([dict(line(value), spans=[dict(offset=40, length=size)])])
            raw["words"] = [
                dict(line("نِسْبَة", x=5, w=1), span=dict(offset=40, length=3), confidence=.95),
                dict(line("١٩٪", x=1, w=1), span=dict(offset=44, length=3), confidence=.95),
            ]
            layout = reconstruct(raw)
            self.assertEqual(layout["text"], value)
            self.assertIn("layout-merged-cells-review", layout["reviewReasons"])

    def test_offline_queue_from_five_tiff_frames_keeps_page_identity_and_review(self):
        # Distinct blank frame markers, plus known OCR output. No recognition engine is invoked.
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, EDITORLM_OCR_REQUEST_ID=str(uuid.uuid4())):
            root = Path(directory).resolve()
            relative = "sources/تقرير ٢٠٢٧ – données.tiff"
            source = root / relative
            source.parent.mkdir()
            frames = [Image.new("RGB", (80, 100), (i, 0, 0)) for i in range(5)]
            try:
                frames[0].save(source, save_all=True, append_images=frames[1:])
            finally:
                for frame in frames:
                    frame.close()
            sha = azure_ocr.digest(source)
            record = dict(create_source_lifecycle(sha), sourceSha256=sha, format="image")
            registry = dict(empty_source_registry(), sources={relative: record})
            state = root / ".editorlm/state/source-registry.json"
            state.parent.mkdir(parents=True)
            state.write_text(json.dumps(registry), encoding="utf-8")
            with self.assertRaises(azure_ocr.AzureOcrPending):
                ocr.process_ocr(root, relative, source, registry, selected_languages="auto")
            folder = azure_ocr.job_root(root)
            request = json.loads((folder / "request.json").read_bytes())
            self.assertIsNone(request["languageSelection"]["locale"])
            self.assertEqual(request["batches"][0]["pages"], [1, 2, 3, 4, 5])
            pages = []
            for n, (_, title, token) in enumerate(PRINT.values(), 1):
                raw = page([line(title)], n)
                raw["words"] = [dict(line(token, x=i, w=.5), confidence=.69 if i == 0 else .99)
                                for i in range(4)]
                pages.append(raw)
            response = folder / "batch-0000.result.json"
            azure_ocr.write_json(response, dict(status="succeeded", analyzeResult=dict(
                pages=pages, modelId=azure_ocr.MODEL, apiVersion=azure_ocr.API_VERSION)))
            # A result alone never grants permission to publish an unacknowledged batch.
            with self.assertRaises(azure_ocr.AzureOcrPending):
                ocr.process_ocr(root, relative, source, registry, selected_languages="auto")
            azure_ocr.write_json(folder / "batch-0000.job.json",
                                 dict(phase="acknowledged", resultSha256=azure_ocr.digest(response)))
            ocr.process_ocr(root, relative, source, registry, selected_languages="auto")
            record = registry["sources"][relative]
            published = record["lastProcessed"]
            self.assertEqual(published["ocrReviewPendingCount"], 5)
            self.assertEqual(published["ocrLanguages"], "auto")
            queue = json.loads((root / record["ocrPending"]["reviewQueuePath"]).read_bytes())["items"]
            mapping = json.loads((root / published["locationMapPath"]).read_bytes())
            lines = (root / published["parsedTextPath"]).read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(mapping["entries"]), 5)
            for n, (item, location, (_, title, token)) in enumerate(zip(queue, mapping["entries"], PRINT.values()), 1):
                self.assertEqual(item["viewRequest"]["page"], n)
                self.assertEqual(item["viewRequest"]["source_sha256"], sha)
                self.assertEqual(item["reasons"], ["azure-low-confidence"])
                self.assertEqual(item["lowConfidenceRegions"][0]["text"], token)
                self.assertFalse(item["ocrUnusable"])
                self.assertEqual(location["pageNumber"], n)
                self.assertIn(title, lines[location["parsedTextLineStart"]-1:location["parsedTextLineEnd"]])
            # A second run reuses the unchanged text and review queue without another request.
            before = state.read_bytes()
            with patch.object(azure_ocr, "prepare", side_effect=AssertionError("repeated OCR")):
                ocr.process_ocr(root, relative, source, registry, selected_languages="auto")
            self.assertEqual(state.read_bytes(), before)
            self.assertEqual(azure_ocr.digest(source), sha)


if __name__ == "__main__":
    unittest.main()
