"""Cross-document links through active validators, without network access."""
from pathlib import Path
import sys
import tempfile
import unittest
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject, TextStringObject

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
from local_document_links import check_local_reference
from document_validation import validate_document
from docx_validation import validate_docx


class LocalDocumentLinksTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name); (self.root / "work").mkdir()
        self.target = self.root / "work/יעד מקומי.html"
        self.target.write_text('<html><body><p id="finding">Evidence location</p></body></html>', encoding="utf-8")
        self.link = self.target.as_uri() + "#finding"

    def test_html_paths_fragments_and_unopened_scopes(self):
        source = self.root / "work/delivery.html"
        for reference, expected in ((self.link, "passed"), (self.link.replace("finding", "missing"), "failed"),
                                    ("missing.html#finding", "failed"), ("https://example.invalid/#finding", "not_checked")):
            source.write_text('<html><body><a href="' + reference + '">Link</a></body></html>', encoding="utf-8")
            before = (source.read_bytes(), self.target.read_bytes())
            result = validate_document(self.root, source, "html")
            self.assertEqual(result["validation"]["references"]["status"], expected, result)
            self.assertEqual((source.read_bytes(), self.target.read_bytes()), before)
        for reference in ("../../outside.html#finding", "file://server/share/private.html#finding", "../sources/evidence.html#finding"):
            if "sources" in reference:
                (self.root / "sources").mkdir(); (self.root / "sources/evidence.html").write_text('protected', encoding="utf-8")
            self.assertEqual(check_local_reference(self.root, source, reference)["status"], "not_checked")
        self.assertEqual(check_local_reference(self.root, source, "bad%xx.html")["status"], "broken")

    def test_pdf_page_fragment_bounds(self):
        target = self.root / "work/target.pdf"
        writer = PdfWriter(); writer.add_blank_page(200, 200)
        with target.open("wb") as stream: writer.write(stream)
        source = self.root / "work/delivery.html"
        before = target.read_bytes()
        for fragment, expected in (("page=1", "valid"), ("page=2", "broken"), ("page=0", "broken"), ("named", "not_checked")):
            self.assertEqual(check_local_reference(self.root, source, "target.pdf#" + fragment)["status"], expected)
        self.assertEqual(target.read_bytes(), before)

    def test_docx_separate_anchor_and_creation_destination_base(self):
        document = Document(); paragraph = document.add_paragraph("Link: ")
        ref = document.part.relate_to("יעד%20מקומי.html", RT.HYPERLINK, is_external=True)
        link = OxmlElement("w:hyperlink"); link.set(qn("r:id"), ref); link.set(qn("w:anchor"), "finding")
        paragraph._p.append(link)
        (self.root / "staging").mkdir(); staged = self.root / "staging/generated.docx"
        document.save(staged); before = staged.read_bytes()
        report = validate_docx(staged, project_root=self.root, document_path=self.root / "work/delivery.docx")
        self.assertEqual(report["references"]["status"], "passed", report)
        self.assertEqual(staged.read_bytes(), before)
        link.set(qn("w:anchor"), "missing"); document.save(staged)
        self.assertEqual(validate_docx(staged, project_root=self.root, document_path=self.root / "work/delivery.docx")["references"]["status"], "failed")
        self.assertEqual(check_local_reference(self.root, staged, self.link, "other")["status"], "broken")

    def test_pdf_uri_to_local_html_and_docx_bookmark(self):
        target = self.root / "work/bookmarks.docx"
        document = Document(); p = document.add_paragraph("Destination")
        marker = OxmlElement("w:bookmarkStart"); marker.set(qn("w:id"), "1"); marker.set(qn("w:name"), "entry"); p._p.append(marker)
        end = OxmlElement("w:bookmarkEnd"); end.set(qn("w:id"), "1"); p._p.append(end); document.save(target)
        source = self.root / "work/delivery.pdf"
        for uri, expected in ((self.link, "passed"), ("bookmarks.docx#entry", "passed"), ("bookmarks.docx#absent", "failed")):
            writer = PdfWriter(); writer.add_blank_page(200, 200)
            annotation = DictionaryObject({NameObject("/Subtype"): NameObject("/Link"), NameObject("/Rect"): ArrayObject([NumberObject(v) for v in (0, 0, 50, 50)]), NameObject("/A"): DictionaryObject({NameObject("/S"): NameObject("/URI"), NameObject("/URI"): TextStringObject(uri)})})
            writer.pages[0][NameObject("/Annots")] = ArrayObject([writer._add_object(annotation)])
            with source.open("wb") as stream: writer.write(stream)
            before = (source.read_bytes(), target.read_bytes())
            report = validate_document(self.root, source, "pdf")
            self.assertEqual(report["validation"]["references"]["status"], expected, report)
            self.assertEqual((source.read_bytes(), target.read_bytes()), before)


if __name__ == "__main__": unittest.main()
