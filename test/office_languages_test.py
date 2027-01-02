"""Synthetic Office packages only. No COM, installed editors, accounts or user templates."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from docx import Document
from docx.oxml.ns import qn as word_name
from openpyxl import load_workbook
from pptx import Presentation
from pptx.oxml.ns import qn as slide_name


TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location("office_creation", TOOLS / "office-live.py")
office = importlib.util.module_from_spec(spec)
spec.loader.exec_module(office)

LANGUAGES = {"en": "en-US", "fr": "fr-FR", "es": "es-ES", "ar": "ar-SA", "he": "he-IL"}
EXTENSIONS = {"word": "docx", "excel": "xlsx", "powerpoint": "pptx"}


class OfficeLanguageTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="office-languages-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / "work").mkdir()
        (self.root / "sources/templates").mkdir(parents=True)

    def create(self, kind, language, name=None, template=None):
        relative = f"work/{name or language}.{EXTENSIONS[kind]}"
        with patch.object(office, "run_com", side_effect=AssertionError("No Office automation")):
            result = office.handle(self.root, {"operation": "create_document", "kind": kind,
                                            "output": relative, "language": language, "template": template})
        self.assertTrue(result["ok"])
        self.assertEqual(result["result"]["path"], relative)
        return self.root / relative

    def test_word_separates_paragraph_direction_table_order_and_proofing(self):
        for language, proofing in LANGUAGES.items():
            with self.subTest(language=language):
                rtl = language in ("ar", "he")
                doc = Document(self.create("word", language))
                self.assertEqual(doc.core_properties.language, proofing)
                normal = doc.styles["Normal"].element
                self.assertEqual(bool(normal.xpath("./w:pPr/w:bidi")), rtl)
                self.assertFalse(normal.xpath("./w:rPr/w:rtl"))
                lang = normal.xpath("./w:rPr/w:lang")[0]
                self.assertEqual(lang.get(word_name("w:bidi" if rtl else "w:val")), proofing)
                table = doc.styles["Normal Table"].element
                self.assertEqual(bool(table.xpath("./w:tblPr/w:bidiVisual")), rtl)
                self.assertEqual(doc.paragraphs, [])

    def test_workbook_labels_and_sheet_direction(self):
        titles = {"en": "Sheet", "fr": "Feuil1", "es": "Hoja1", "ar": "ورقة1", "he": "גיליון1"}
        for language, proofing in LANGUAGES.items():
            with self.subTest(language=language):
                book = load_workbook(self.create("excel", language))
                self.addCleanup(book.close)
                self.assertEqual(book.properties.language, proofing)
                self.assertEqual(book.active.title, titles[language])
                self.assertEqual(book.active.sheet_view.rightToLeft, language in ("ar", "he"))
                self.assertEqual(book.active["A1"].value, None)

    def test_presentation_defaults_include_slide_masters_without_creating_slides(self):
        for language, proofing in LANGUAGES.items():
            with self.subTest(language=language):
                deck = Presentation(self.create("powerpoint", language))
                self.assertEqual(len(deck.slides), 0)
                self.assertEqual(deck.slide_width, 12192000)
                self.assertEqual(deck.slide_height, 6858000)
                self.assertEqual(deck.core_properties.language, proofing)
                for part in (deck, deck.slide_master, deck.slide_layouts[0]):
                    defaults = list(part._element.iter(slide_name("a:defRPr")))
                    self.assertTrue(defaults)
                    self.assertTrue(all(node.get("lang") == proofing for node in defaults))
                    paragraphs = list(part._element.iter(slide_name("a:lvl1pPr")))
                    self.assertTrue(paragraphs)
                    self.assertTrue(all((node.get("rtl") == "1") == (language in ("he", "ar")) for node in paragraphs))

    def test_selected_template_keeps_its_own_language_format_and_source_bytes(self):
        for kind, extension in EXTENSIONS.items():
            with self.subTest(kind=kind):
                original = self.create(kind, "fr")
                template = self.root / "sources/templates" / ("Faculté تقرير 25." + extension)
                data = original.read_bytes()
                template.write_bytes(data)
                output = self.create(kind, "ar", "عمل 25 (USD) תיק", str(template))
                self.assertEqual(template.read_bytes(), data)
                with ZipFile(template) as source, ZipFile(output) as new:
                    self.assertEqual(new.read("docProps/core.xml"), source.read("docProps/core.xml"))
                    for name in ("word/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml",
                                 "ppt/presentation.xml", "ppt/slideMasters/slideMaster1.xml"):
                        if name in source.namelist():
                            self.assertEqual(new.read(name), source.read(name))
                    self.assertIn(template.stem, new.read("docProps/custom.xml").decode())
                    self.assertNotIn(str(template.parent), new.read("docProps/custom.xml").decode())

    def test_creation_preserves_existing_outputs_and_protected_locations(self):
        output = self.create("word", "es")
        before = output.read_bytes()
        with self.assertRaises(office.OfficeEditError) as conflict:
            self.create("word", "es")
        self.assertEqual(conflict.exception.code, "office_file_exists")
        self.assertEqual(output.read_bytes(), before)
        for path in ("sources/templates/a.docx", "work/../sources/a.docx"):
            with self.assertRaises(office.OfficeEditError) as invalid:
                office.handle(self.root, {"operation": "create_document", "kind": "word", "output": path, "language": "ar"})
            self.assertEqual(invalid.exception.code, "office_work_file_required")


if __name__ == "__main__":
    unittest.main()
