"""Office documents under work/ are read and edited in place, never copied."""
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile

from docx import Document
from lxml import etree
from openpyxl import Workbook
from pptx import Presentation

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
from office_word_ooxml import OfficeEditError, WordDocument, W_NS  # noqa: E402
from office_pptx_xlsx_ooxml import PresentationDocument, WorkbookDocument  # noqa: E402

TEMPLATE = TOOLS.parents[1] / "templates/defaults/Hebrew-Template.dotx"


def word_fixture(path):
    document = Document()
    document.add_heading("כותרת המסמך", 1)
    paragraph = document.add_paragraph("שלום ")
    paragraph.add_run("עולם").bold = True
    paragraph.add_run(" וטקסט נוסף.")
    document.add_paragraph("פסקה למחיקה")
    document.add_paragraph("Third paragraph.")
    document.save(str(path))


def texts(path):
    return [item["text"] for item in WordDocument(path).read()["paragraphs"]]


class WordFileRouteTest(unittest.TestCase):
    def setUp(self):
        warnings.simplefilter("error", FutureWarning)
        self.folder = tempfile.TemporaryDirectory()
        self.path = pathlib.Path(self.folder.name) / "brief.docx"
        word_fixture(self.path)

    def tearDown(self):
        self.folder.cleanup()

    def edit(self, operations, track=True):
        document = WordDocument(self.path)
        document.apply_all(operations, track)
        document.save(self.path)

    def test_tracked_edits_accept_and_reject(self):
        self.edit([
            {"type": "replace_text", "paragraph": 2, "expected_text": "שלום עולם וטקסט נוסף.", "find": "עולם ו", "text": "עולם יפה ו"},
            {"type": "insert_paragraph", "paragraph": 2, "expected_text": "שלום עולם וטקסט נוסף.", "position": "after", "text": "חדש", "style": "Normal"},
            {"type": "delete_paragraph", "paragraph": 3, "expected_text": "פסקה למחיקה"},
            {"type": "apply_style", "paragraph": 4, "expected_text": "Third paragraph.", "style": "Heading 2"},
            {"type": "add_comment", "paragraph": 4, "expected_text": "Third paragraph.", "find": "Third", "comment": "מקור"},
        ])
        read = WordDocument(self.path).read()
        self.assertEqual([p["text"] for p in read["paragraphs"]], ["כותרת המסמך", "שלום עולם יפה וטקסט נוסף.", "חדש", "", "Third paragraph."])
        self.assertGreater(read["editorlmRevisions"], 0)
        authors = set(etree.fromstring(zipfile.ZipFile(self.path).read("word/document.xml")).xpath("//w:ins/@w:author|//w:del/@w:author", namespaces={"w": W_NS}))
        self.assertEqual(authors, {"EditorLM"})
        accepted = WordDocument(self.path)
        accepted.review("accept")
        self.assertEqual([p["text"] for p in accepted.read()["paragraphs"]], ["כותרת המסמך", "שלום עולם יפה וטקסט נוסף.", "חדש", "Third paragraph."])
        rejected = WordDocument(self.path)
        rejected.review("reject")
        self.assertEqual([(p["text"], p["style"]) for p in rejected.read()["paragraphs"]],
                         [("כותרת המסמך", "Heading 1"), ("שלום עולם וטקסט נוסף.", "Normal"), ("פסקה למחיקה", "Normal"), ("Third paragraph.", "Normal")])

    def test_changed_text_is_never_overwritten(self):
        before = self.path.read_bytes()
        document = WordDocument(self.path)
        with self.assertRaises(OfficeEditError) as raised:
            document.apply_all([
                {"type": "replace_text", "paragraph": 4, "expected_text": "Third paragraph.", "text": "ok"},
                {"type": "replace_text", "paragraph": 2, "expected_text": "something else", "text": "x"},
            ], True)
        self.assertEqual(raised.exception.code, "office_text_changed")
        self.assertEqual(self.path.read_bytes(), before)
        with self.assertRaises(OfficeEditError) as ambiguous:
            WordDocument(self.path).apply_all([{"type": "replace_text", "paragraph": 2, "expected_text": "שלום עולם וטקסט נוסף.", "find": "ו", "text": "x"}], True)
        self.assertEqual(ambiguous.exception.code, "office_find_ambiguous")

    def test_untracked_edit_when_requested(self):
        self.edit([{"type": "replace_text", "paragraph": 2, "expected_text": "שלום עולם וטקסט נוסף.", "text": "הכול חדש"},
                   {"type": "delete_paragraph", "paragraph": 3, "expected_text": "פסקה למחיקה"}], track=False)
        self.assertEqual(texts(self.path), ["כותרת המסמך", "הכול חדש", "Third paragraph."])
        self.assertEqual(WordDocument(self.path).read()["editorlmRevisions"], 0)

    def test_content_controls_by_tag(self):
        document = Document(str(self.path))
        inline = etree.fromstring(
            '<w:sdt xmlns:w="%s"><w:sdtPr><w:alias w:val="Client"/><w:tag w:val="client"/><w:showingPlcHdr/></w:sdtPr>'
            '<w:sdtContent><w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>לחץ כאן</w:t></w:r></w:sdtContent></w:sdt>' % W_NS)
        document.paragraphs[3]._p.append(inline)
        document.save(str(self.path))
        edit = {"type": "fill_content_control", "tag": "client", "text": "ישראל ישראלי"}
        for extra, code in [({}, "office_expected_text_required"), ({"expected_text": "שם אחר"}, "office_text_changed")]:
            with self.assertRaises(OfficeEditError) as refused:
                self.edit([dict(edit, **extra)])
            self.assertEqual(refused.exception.code, code)
        self.edit([dict(edit, expected_text="לחץ כאן")])
        controls = WordDocument(self.path).read()["contentControls"]
        self.assertEqual(controls, [{"tag": "client", "title": "Client", "text": "ישראל ישראלי", "placeholder": False}])
        with self.assertRaises(OfficeEditError) as missing:
            WordDocument(self.path).apply_all([{"type": "fill_content_control", "tag": "none", "text": "x"}], True)
        self.assertEqual(missing.exception.code, "office_content_control_missing")


class PresentationAndWorkbookTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.folder.name)

    def tearDown(self):
        self.folder.cleanup()

    def test_presentation_text_notes_and_slides(self):
        path = self.root / "deck.pptx"
        presentation = Presentation()
        slide = presentation.slides.add_slide(presentation.slide_layouts[1])
        slide.shapes.title.text = "כותרת"
        slide.placeholders[1].text = "א\nב"
        presentation.save(str(path))
        document = PresentationDocument(path)
        read = document.read()
        slide_id = read["slides"][0]["slide"]
        body = next(shape["shape"] for shape in read["slides"][0]["shapes"] if shape.get("text") == "א\nב")
        document.apply({"type": "set_text", "slide": slide_id, "shape": body, "expected_text": "א\nב", "text": "1\n2\n3"})
        document.apply({"type": "set_notes", "slide": slide_id, "expected_text": "", "text": "הערות"})
        document.apply({"type": "add_slide", "layout": "Title Only", "title": "שני", "after_slide": slide_id})
        with self.assertRaises(OfficeEditError):
            document.apply({"type": "set_text", "slide": slide_id, "shape": body, "expected_text": "stale", "text": "x"})
        document.save(path)
        slides = PresentationDocument(path).read()["slides"]
        self.assertEqual([s["index"] for s in slides], [1, 2])
        self.assertIn("1\n2\n3", [shape.get("text") for shape in slides[0]["shapes"]])
        self.assertEqual(slides[0]["notes"], "הערות")
        removed = PresentationDocument(path)
        removed.apply({"type": "delete_slide", "slide": slides[1]["slide"], "expected_title": "שני"})
        removed.save(path)
        self.assertEqual(PresentationDocument(path).read()["slideCount"], 1)

    def test_workbook_values_checked_and_marked(self):
        path = self.root / "data.xlsx"
        book = Workbook()
        sheet = book.active
        sheet.title = "נתונים"
        sheet["B1"], sheet["B2"] = 5, "=B1*2"
        book.save(str(path))
        document = WorkbookDocument(path)
        document.apply({"type": "set_values", "sheet": "נתונים", "range": "B1:B2", "expected": [[5], ["=B1*2"]], "values": [[7], ["=B1*3"]]})
        with self.assertRaises(OfficeEditError) as stale:
            document.apply({"type": "set_values", "range": "B1", "expected": [[5]], "values": [[1]]})
        self.assertEqual(stale.exception.code, "office_text_changed")
        document.save(path)
        cells = WorkbookDocument(path).read("נתונים", "B1:B2")["cells"]
        self.assertEqual(cells[0][0]["v"], 7)
        self.assertEqual(cells[1][0]["f"], "=B1*3")
        self.assertIn("previous value: 5", cells[0][0]["note"])
        # Comments add VML drawings; that must not block the next edit.
        again = WorkbookDocument(path)
        again.apply({"type": "add_sheet", "name": "סיכום"})

    def test_workbook_with_chart_is_not_edited_by_file_route(self):
        path = self.root / "chart.xlsx"
        from openpyxl.chart import BarChart, Reference
        book = Workbook()
        sheet = book.active
        sheet.append([1])
        chart = BarChart()
        chart.add_data(Reference(sheet, min_col=1, min_row=1, max_row=1))
        sheet.add_chart(chart, "C3")
        book.save(str(path))
        document = WorkbookDocument(path)
        with self.assertRaises(OfficeEditError) as refused:
            document.apply({"type": "add_sheet", "name": "x"})
        self.assertEqual(refused.exception.code, "office_workbook_complex")


class CommandLineTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.folder.name)
        (self.root / "work").mkdir()
        (self.root / "sources").mkdir()
        word_fixture(self.root / "work/brief.docx")

    def tearDown(self):
        self.folder.cleanup()

    def call(self, request):
        request_file = self.root / "request.json"
        request_file.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        completed = subprocess.run([sys.executable, str(TOOLS / "office-live.py"), "--project-root", str(self.root), "--request-file", str(request_file)],
                                   capture_output=True, text=True, encoding="utf-8", check=True)
        return json.loads(completed.stdout)

    def test_edits_in_place_without_copies(self):
        read = self.call({"operation": "word_read", "path": "work/brief.docx"})
        self.assertTrue(read["ok"])
        self.assertEqual(read["result"]["route"], "file")
        edited = self.call({"operation": "word_edit", "path": "work/brief.docx", "operations": [
            {"type": "replace_text", "paragraph": 4, "expected_text": "Third paragraph.", "text": "Changed."}]})
        self.assertTrue(edited["ok"])
        self.assertEqual(sorted(p.name for p in (self.root / "work").iterdir()), ["brief.docx"])

    def test_open_document_on_this_platform_is_not_edited(self):
        (self.root / "work/~$brief.docx").write_bytes(b"owner")
        before = (self.root / "work/brief.docx").read_bytes()
        refused = self.call({"operation": "word_edit", "path": "work/brief.docx", "operations": [
            {"type": "replace_text", "paragraph": 4, "expected_text": "Third paragraph.", "text": "x"}]})
        self.assertEqual(refused["error"]["code"], "office_document_unreachable" if sys.platform == "win32" else "office_open_elsewhere")
        self.assertEqual((self.root / "work/brief.docx").read_bytes(), before)

    def test_protected_and_mismatched_paths_are_refused(self):
        self.assertEqual(self.call({"operation": "word_read", "path": "sources/a.docx"})["error"]["code"], "office_work_file_required")
        self.assertEqual(self.call({"operation": "word_read", "path": "work/../sources/a.docx"})["error"]["code"], "office_work_file_required")
        self.assertEqual(self.call({"operation": "excel_read", "path": "work/brief.docx"})["error"]["code"], "office_wrong_tool")

    def test_create_from_template_and_blank(self):
        created = self.call({"operation": "create_document", "kind": "word", "output": "work/מכתב.docx", "template": str(TEMPLATE), "template_label": "Hebrew-Template"})
        self.assertTrue(created["ok"], created)
        path = self.root / "work/מכתב.docx"
        with zipfile.ZipFile(path) as archive:
            types = archive.read("[Content_Types].xml").decode()
            self.assertNotIn("template.main", types)
            self.assertIn("EditorLMTemplate", archive.read("docProps/custom.xml").decode())
            self.assertNotIn("attachedTemplate", archive.read("word/settings.xml").decode())
        Document(str(path))
        again = self.call({"operation": "create_document", "kind": "word", "output": "work/מכתב.docx"})
        self.assertEqual(again["error"]["code"], "office_file_exists")
        for kind, name in (("excel", "work/טבלה.xlsx"), ("powerpoint", "work/מצגת.pptx"), ("word", "work/ריק.docx")):
            self.assertTrue(self.call({"operation": "create_document", "kind": kind, "output": name, "language": "he"})["ok"])


if __name__ == "__main__":
    unittest.main()
