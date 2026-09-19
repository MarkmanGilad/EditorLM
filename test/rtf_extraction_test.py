"""RTF text/provenance regressions; no converter, renderer or provider required."""
import runpy
import sys
import tempfile
import unittest
from unittest.mock import Mock
from pathlib import Path
from rtf_extraction_probe import FIXTURE, EXPECTED

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
extract = runpy.run_path(str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools/extract-source.py"))["extract_rtf"]


class RtfExtractionTests(unittest.TestCase):
    def read(self, raw):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "fixture.rtf"
            source.write_bytes(raw)
            metadata = {}
            text, entries = extract(source, metadata)
            self.assertEqual(source.read_bytes(), raw)
            for entry in entries:
                self.assertLess(entry["sourceByteStart"], entry["sourceByteEnd"])
                self.assertLessEqual(entry["sourceByteEnd"], len(raw))
                self.assertGreaterEqual(entry["parsedTextLineStart"], 1)
                self.assertLessEqual(entry["parsedTextLineEnd"], len(text.splitlines()))
            return text, entries, metadata

    def test_all_named_text_destinations_have_locations(self):
        text, entries, metadata = self.read(FIXTURE)
        for token in EXPECTED.values():
            self.assertIn(token, text)
            self.assertTrue(any(token in "\n".join(text.splitlines()[e["parsedTextLineStart"]-1:e["parsedTextLineEnd"]]) for e in entries))
        for destination in ("header", "footer", "footnote", "annotation", "fldrslt"):
            self.assertTrue(any(e["rtfDestination"].startswith(destination + "[") for e in entries))
        self.assertNotIn("DATE", text)
        self.assertNotIn("01020304", text)
        self.assertIn("object", [d["destination"] for d in metadata["rtfInventory"]["destinations"]])

    def test_nested_fallback_codepages_and_surrogates(self):
        text, _, _ = self.read(br"{\rtf1\ansi\ansicpg1255\uc1\u1488?{\uc0\u1489}\u1490? \'f9\'ec\'e5\'ed {\ansicpg1252\'e9} \'f9\'ec\'e5\'ed \u-10179?\u-8704?}")
        self.assertEqual(text.strip(), "אבג שלום é שלום 😀")

    def test_literal_bytes_and_multibyte_escapes(self):
        raw = br"{\rtf1\ansi\ansicpg1255 " + "שלום".encode("cp1255") + b"}"
        self.assertEqual(self.read(raw)[0].strip(), "שלום")
        self.assertEqual(self.read(br"{\rtf1\ansi\ansicpg932\'82\'a0}")[0].strip(), "あ")

    def test_skipped_binary_and_unknown_groups_do_not_leak(self):
        text, _, metadata = self.read(br"{\rtf1 Before{\object\bin4 {}\x}{\*\unknown Hidden{\footnote Still hidden}}After}")
        self.assertNotIn("hidden", text.lower())
        self.assertIn("After", text)
        self.assertIn("unknown", [d["destination"] for d in metadata["rtfInventory"]["destinations"]])

    def test_images_in_fallback_containers_keep_distinct_byte_locations(self):
        raw = br"{\rtf1 Before{\pict\pngblip 00}{\*\shppict{\pict\jpegblip 11}}After \\pict}"
        text, _, metadata = self.read(raw)
        images = metadata["rtfInventory"]["images"]
        self.assertEqual(len(images), 2)
        self.assertNotEqual(images[0]["id"], images[1]["id"])
        for image in images:
            self.assertTrue(raw[image["sourceByteStart"]:image["sourceByteEnd"]].startswith(br"{\pict"))
            self.assertTrue(image["completionRequired"])
            self.assertEqual(image["status"], "pending")
        self.assertIn("Before", text)
        self.assertIn("After", text)
        self.assertNotIn("pngblip", text)

    def test_image_only_rtf_publishes_an_empty_text_inventory_not_fake_text(self):
        text, entries, metadata = self.read(br"{\rtf1{\pict\pngblip 00}}")
        self.assertEqual(text, "")
        self.assertEqual(entries, [])
        self.assertEqual(metadata["rtfInventory"]["imageCount"], 1)

    def test_rtf_image_limit_is_visible_and_binary_payload_is_not_parsed(self):
        raw = br"{\rtf1 Body{\object\bin6 \pict }" + br"{\pict 00}" * 902 + b"}"
        text, _, metadata = self.read(raw)
        self.assertIn("Body", text)
        inventory = metadata["rtfInventory"]
        self.assertEqual(inventory["imageCount"], 902)
        self.assertEqual(len(inventory["images"]), 901)
        self.assertEqual(inventory["images"][-1]["id"], "rtf-image-inventory-limit")
        self.assertEqual(inventory["images"][-1]["status"], "unresolved")

    def test_malformed_input_is_rejected_without_guessing(self):
        for raw in (br"{\rtf1 broken", br"{\rtf1\'zz}", br"{\rtf1\bin99 x}",
                    br"{\rtf1\ansicpg99999 x}", br"{\rtf1\u-10179?}", br"{\rtf1 x}tail"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                source = Mock()
                source.stat.return_value.st_size = len(raw)
                source.read_bytes.return_value = raw
                extract(source)


if __name__ == "__main__":
    unittest.main()
