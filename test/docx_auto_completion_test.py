"""Automatic DOCX completion uses extracted evidence, not an agent attestation."""
import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image

TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
from source_coverage import extraction_coverage, source_coverage_complete
spec = importlib.util.spec_from_file_location("docx_auto_extract", TOOLS / "extract-source.py")
extractor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extractor)

class CompletionTests(unittest.TestCase):
    def inspect(self, file):
        before = file.read_bytes()
        metadata = {}
        text, entries = extractor.extract_docx(file, metadata, {})
        sha = hashlib.sha256(before).hexdigest()
        p = dict(sourceSha256=sha, canonicalTextSha256=hashlib.sha256(text.encode()).hexdigest(), locationMapSha256="b"*64)
        p["docxInventoryBinding"] = dict(version=5, **p)
        record = dict(format="docx", sourceSha256=sha, lastProcessed=p)
        p["coverage"] = extraction_coverage(file, record, metadata)
        self.assertEqual(file.read_bytes(), before)
        return text, entries, metadata, record

    def test_styled_text_table_and_stored_page_field_complete_automatically(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder)/"ordinary.docx"
            doc = Document()
            doc.add_heading("Heading", 1)
            doc.add_paragraph("Body text").runs[0].bold = True
            table = doc.add_table(rows=2, cols=2)
            for cell, text in zip([c for row in table.rows for c in row.cells], ["A1", "B1", "A2", "B2"]): cell.text = text
            run = doc.sections[0].footer.paragraphs[0].add_run()
            field = OxmlElement("w:fldSimple"); field.set(qn("w:instr"), "PAGE \\* Arabic")
            r = OxmlElement("w:r"); t = OxmlElement("w:t"); t.text = "1"; r.append(t); field.append(r); run._r.addnext(field)
            name_field = OxmlElement("w:fldSimple"); name_field.set(qn("w:instr"), " FILENAME \\p ")
            nr = OxmlElement("w:r"); nt = OxmlElement("w:t"); nt.text = "stored-name.docx"; nr.append(nt); name_field.append(nr); field.addnext(name_field)
            doc.save(file)
            text, entries, metadata, record = self.inspect(file)
            for token in ["Body text", "A1", "B1", "A2", "B2"]: self.assertIn(token, text)
            self.assertTrue(any("cell[" in item["sourceLocation"] for item in entries))
            self.assertEqual(metadata["docxInventory"]["gaps"], [])
            self.assertTrue(source_coverage_complete(record))

    def test_attached_image_retains_required_review(self):
        with tempfile.TemporaryDirectory() as folder:
            image = Path(folder)/"image.png"; Image.new("RGB", (20,20), "red").save(image)
            file = Path(folder)/"image.docx"; doc = Document(); doc.add_paragraph("Text"); doc.add_picture(str(image)); doc.save(file)
            _, _, metadata, record = self.inspect(file)
            self.assertEqual(len(metadata["docxInventory"]["visuals"]), 1)
            self.assertFalse(source_coverage_complete(record))

    def test_uninterpreted_content_is_not_silently_approved(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder)/"unsupported.docx"; doc = Document(); doc.add_paragraph("Text")
            doc._element.body.append(OxmlElement("w:futureObject")); doc.save(file)
            _, _, metadata, record = self.inspect(file)
            self.assertTrue(metadata["docxInventory"]["gaps"])
            self.assertFalse(source_coverage_complete(record))

if __name__ == "__main__": unittest.main()
