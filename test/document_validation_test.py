"""Existing HTML/PDF validation through the active CLI; no external I/O."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject, TextStringObject

TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
from document_validation import validate_document


class DocumentValidationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name); (self.root / "work").mkdir()

    def check(self, source, format_name):
        before = source.read_bytes()
        result = validate_document(self.root, source, format_name)
        self.assertEqual(source.read_bytes(), before)
        self.assertEqual(result["validation"]["template"]["status"], "not_checked")
        self.assertEqual(result["validation"]["visual"]["status"], "not_checked")
        self.assertFalse(result["review"]["visualVerified"])
        return result

    def test_html_anchors_and_external_links_are_distinguished(self):
        source = self.root / "work/page.html"
        source.write_text('<html><body><a id="target" name="target">עברית</a><a href="#target">jump</a></body></html>', encoding="utf-8")
        self.assertEqual(self.check(source, "html")["validation"]["references"]["status"], "passed")
        for extra, expected in (('<a href="#missing">bad</a>', "failed"), ('<a href="https://example.invalid">external</a>', "not_checked"), ('<base href="https://example.invalid/">', "not_checked"), ('<p id="target">duplicate</p>', "failed")):
            source.write_text('<html><body><p id="target">text</p><a href="#target">jump</a>' + extra + '</body></html>', encoding="utf-8")
            self.assertEqual(self.check(source, "html")["validation"]["references"]["status"], expected)

    def test_invalid_html_and_pdf_have_no_structural_pass(self):
        for suffix, data in (("html", b'\xff'), ("html", b'<p>fragment</p>'), ("pdf", b'%PDF-1.7 broken')):
            source = self.root / ("work/broken." + suffix); source.write_bytes(data)
            result = self.check(source, suffix)
            self.assertEqual(result["validation"]["structure"]["status"], "failed")
            self.assertEqual(result["review"]["reason"], "structural_validation_failed")

    def test_pdf_page_targets_and_unfollowed_actions(self):
        source = self.root / "work/pages.pdf"
        for target, expected in (("page", "passed"), ("missing", "failed"), ("external", "not_checked")):
            writer = PdfWriter(); writer.add_blank_page(200, 200); writer.add_blank_page(200, 200)
            link = DictionaryObject({NameObject("/Type"): NameObject("/Annot"), NameObject("/Subtype"): NameObject("/Link"), NameObject("/Rect"): ArrayObject([NumberObject(v) for v in (0, 0, 50, 50)])})
            if target == "page": link[NameObject("/Dest")] = ArrayObject([writer.pages[1].indirect_reference, NameObject("/Fit")])
            elif target == "missing": link[NameObject("/Dest")] = TextStringObject("absent")
            else: link[NameObject("/A")] = DictionaryObject({NameObject("/S"): NameObject("/URI"), NameObject("/URI"): TextStringObject("https://example.invalid")})
            writer.pages[0][NameObject("/Annots")] = ArrayObject([writer._add_object(link)])
            with source.open("wb") as stream: writer.write(stream)
            result = self.check(source, "pdf")
            self.assertEqual(result["validation"]["structure"]["pageCount"], 2)
            self.assertEqual(result["validation"]["references"]["status"], expected)
            self.assertIn(result["review"]["status"], ("unavailable", "ready_for_review"))

    def test_cli_validate_rejects_output_and_preserves_input(self):
        main = runpy.run_path(str(TOOLS / "finalize-document.py"))["main"]
        source = self.root / "work/page.html"; source.write_text('<html><body>Existing</body></html>', encoding="utf-8")
        previous = sys.argv
        try:
            sys.argv = ["finalize-document.py", "--project-root", str(self.root), "--source", "work/page.html", "--format", "html", "--mode", "validate"]
            out = io.StringIO()
            with contextlib.redirect_stdout(out): main()
            self.assertEqual(json.loads(out.getvalue())["sourcePath"], "work/page.html")
            sys.argv += ["--output", "work/other.html"]
            with self.assertRaisesRegex(ValueError, "does not accept output"): main()
            self.assertFalse((self.root / "work/other.html").exists())
        finally:
            sys.argv = previous


if __name__ == "__main__": unittest.main()
