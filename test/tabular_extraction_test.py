"""Textual CSV fidelity and bounded, explicit failure (no provider calls)."""
import csv
import datetime
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
extractors = runpy.run_path(str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools/extract-source.py"))
extract = extractors["extract_csv"]


class CsvExtractionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "sample.csv"

    def test_unicode_boms_dialects_and_textual_values(self):
        for encoding in ("utf-8", "utf-8-sig", "utf-16", "utf-32"):
            for separator in (",", ";", "\t", "|"):
                with self.subTest(encoding=encoding, separator=separator):
                    self.path.write_text(f'name{separator}value\nשלום{separator}0012\n', encoding=encoding)
                    before = self.path.read_bytes()
                    text, entries = extract(self.path)
                    self.assertIn("שלום | 0012", text)
                    self.assertEqual([e["sourceLocation"] for e in entries], ["row[1]", "row[2]"])
                    self.assertEqual(self.path.read_bytes(), before)

    def test_quoted_newlines_keep_one_record_location(self):
        self.path.write_bytes(b'name,value\r\n"two\r\nlines",0012\r\nlast,0003\r\n')
        text, entries = extract(self.path)
        self.assertIn("two\nlines | 0012", text)
        self.assertEqual([e["sourceLocation"] for e in entries], ["row[1]", "row[2]", "row[3]"])
        second = entries[1]
        self.assertEqual(second["parsedTextLineEnd"] - second["parsedTextLineStart"], 1)
        self.assertIn("last | 0003", text)

    def test_ambiguous_encoding_malformed_quotes_and_limits_fail(self):
        cases = ["שלום,0012".encode("cp1255"), b'name,value\n"unterminated,1', b'name,\x00value']
        for raw in cases:
            self.path.write_bytes(raw)
            with self.assertRaises(ValueError):
                extract(self.path)
        self.path.write_text("x" * (csv.field_size_limit() + 1), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "field limit"):
            extract(self.path)
        with patch.dict(extract.__globals__, MAX_CSV_BYTES=10):
            with self.assertRaisesRegex(ValueError, "extraction limit"):
                extract(self.path)


class LegacyXlsExtractionTests(unittest.TestCase):
    def test_binary_workbook_preserves_text_locations_and_exposes_raw_values(self):
        import xlwt
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "legacy.xls"
            workbook = xlwt.Workbook()
            sheet = workbook.add_sheet("נתונים")
            sheet.write(0, 0, "שלום")
            sheet.write(0, 1, "0012")
            sheet.write(1, 0, 0.25, xlwt.easyxf(num_format_str="0%"))
            sheet.write(2, 0, datetime.datetime(2026, 9, 17), xlwt.easyxf(num_format_str="YYYY-MM-DD"))
            sheet.write_merge(3, 3, 0, 1, "merged evidence")
            hidden = workbook.add_sheet("Hidden")
            hidden.visibility = 1
            hidden.write(0, 0, "hidden evidence")
            workbook.save(str(source))
            original = source.read_bytes()
            self.assertEqual(original[:8], bytes.fromhex("d0cf11e0a1b11ae1"))
            text, entries = extractors["extract_xls"](source)
            self.assertIn("שלום | 0012", text)
            self.assertIn("hidden evidence", text)
            self.assertIn("merged evidence", text)
            self.assertIn("0.25", text)
            # This is a raw-value extractor, not a formatted workbook renderer.
            self.assertNotIn("25%", text)
            self.assertNotIn("2026-09-17", text)
            locations = {entry["sourceLocation"] for entry in entries}
            self.assertTrue({"נתונים!A1", "נתונים!B1", "נתונים!A3", "Hidden!A1"} <= locations)
            self.assertEqual(source.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
