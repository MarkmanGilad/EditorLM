"""Exercise only newly generated, disposable Office packages. No installed Office needed."""
import hashlib
import importlib.util
from io import BytesIO
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from docx import Document
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.drawing.image import Image as SheetImage
from PIL import Image
from pptx import Presentation
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.util import Pt

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
if __name__ == "__main__" and sys.argv[1:2] == ["--installed-tools"]:
    TOOLS = pathlib.Path(sys.argv[2]).resolve(strict=True)
    del sys.argv[1:3]
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location("office", TOOLS / "office-live.py")
office = importlib.util.module_from_spec(spec)
spec.loader.exec_module(office)
from office_word_ooxml import OfficeEditError
from office_images import pictures


def blob(color, fmt="PNG", dimensions=(100, 50)):
    stream = BytesIO()
    Image.new("RGB", dimensions, color).save(stream, fmt)
    return stream.getvalue()


def parts(path):
    with ZipFile(path) as source:
        return {name: source.read(name) for name in source.namelist()}


class PictureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = pathlib.Path(tmp.name)
        for name in ("work", "sources", ".editorlm/tmp"):
            (self.root / name).mkdir(parents=True)
        self.old, self.new = blob("green"), blob("blue", "JPEG")
        self.image = "sources/צילום מסך 2.JPG"
        (self.root / self.image).write_bytes(self.new)
        self.deck = self.root / "work/מצגת.pptx"
        deck = Presentation()
        for _ in range(2):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            slide.shapes.add_textbox(Pt(8), Pt(20), Pt(240), Pt(40)).text = "כותרת מקורית"
            slide.notes_slide.notes_text_frame.text = "Keep this note"
            for x in (20, 200):
                picture = slide.shapes.add_picture(BytesIO(self.old), Pt(x), Pt(90), Pt(140), Pt(70))
                picture.crop_left = .125
                picture.rotation = 2
                picture.click_action.hyperlink.address = "https://example.invalid/keep"
        deck.save(self.deck)

    def call(self, path, mode, **fields):
        op = {".pptx": "pptx", ".docx": "word", ".xlsx": "excel"}[path.suffix]
        return office.handle(self.root, dict(operation=op + "_" + mode, path="work/" + path.name, **fields))["result"]

    def edit(self, path, *ops, **kwargs):
        return self.call(path, "edit", operations=list(ops), **kwargs)

    def replace(self, row, **fields):
        return {"type": "replace_image", "image_id": row["image_id"], "expected_image": row["expected_image"],
                "image_path": self.image, **fields}

    def test_deck_pictures_reused_on_same_and_other_slide(self):
        data = self.call(self.deck, "read")
        row = data["images"][0]
        self.assertEqual(len(data["images"]), 4)
        self.assertEqual((row["index"], row["slide"], row["shape"], row["width"]), (1, data["slides"][0]["slide"], 3, 140))
        before, original = parts(self.deck), Presentation(self.deck)
        op = self.replace(row, slide=row["slide"], shape=row["shape"])
        self.assertTrue(self.edit(self.deck, op)["saved"])
        target = Presentation(self.deck)
        after = parts(self.deck)
        differences = {name for name in before if before[name] != after.get(name)}
        self.assertEqual(differences - {"[Content_Types].xml"}, {"ppt/slides/slide1.xml", "ppt/slides/_rels/slide1.xml.rels"})
        self.assertEqual(target.slides[0].shapes[1].image.blob, self.new)
        for n, slide in enumerate(target.slides):
            self.assertEqual(slide.notes_slide.notes_text_frame.text, "Keep this note")
            self.assertEqual(slide.shapes[0].text, "כותרת מקורית")
            for i in (1, 2):
                shape, old = slide.shapes[i], original.slides[n].shapes[i]
                for attr in ("shape_id", "name", "left", "top", "width", "height", "crop_left", "rotation"):
                    self.assertEqual(getattr(shape, attr), getattr(old, attr))
                self.assertEqual(shape.click_action.hyperlink.address, "https://example.invalid/keep")
                if (n, i) != (0, 1):
                    self.assertEqual(shape.image.blob, self.old)
        self.assertEqual(list(self.deck.parent.iterdir()), [self.deck])
        self.assertEqual((self.root / self.image).read_bytes(), self.new)
        with self.assertRaisesRegex(OfficeEditError, "changed"):
            self.edit(self.deck, op)

    def test_unused_old_media_removed_and_identical_picture_does_not_save(self):
        rows = self.call(self.deck, "read", images_only=True)["images"]
        self.edit(self.deck, *(self.replace(row) for row in rows))
        data = parts(self.deck)
        self.assertNotIn(self.old, data.values())
        self.assertEqual(list(data.values()).count(self.new), 1)
        before = self.deck.read_bytes()
        op = self.replace(self.call(self.deck, "read")["images"][1])
        self.assertFalse(self.edit(self.deck, op)["saved"])
        self.assertEqual(before, self.deck.read_bytes())

    def test_add_fitted_screenshot_to_a_slide_without_an_existing_picture(self):
        plain = Presentation()
        slide = plain.slides.add_slide(plain.slide_layouts[6])
        plain.save(self.deck)
        info = self.call(self.deck, "read", images_only=True)
        op = dict(type="add_image", image_path=self.image, image_version=info["image_version"],
                  slide=slide.slide_id, left=80, top=50, width=200, height=200, alt="צילום מסך")
        before = self.deck.read_bytes()
        with self.assertRaises(OfficeEditError):
            self.edit(self.deck, dict(op, left=info["slideSize"]["width"]))
        self.assertEqual(before, self.deck.read_bytes())
        self.edit(self.deck, op)
        result = Presentation(self.deck).slides[0].shapes[0]
        self.assertEqual(result.image.blob, self.new)
        self.assertEqual((result.left, result.top, result.width, result.height), (Pt(80), Pt(100), Pt(200), Pt(100)))
        self.assertEqual(self.call(self.deck, "read")["images"][0]["alt"], "צילום מסך")
        with self.assertRaises(OfficeEditError):
            self.edit(self.deck, op)

    def test_sparse_sheet_and_explicit_range_obey_the_read_budget(self):
        path = self.root / "work/sparse.xlsx"
        book = Workbook()
        book.active["A1"] = "First"
        book.active["XFD1048576"] = "Last"
        book.save(path)
        document = office.WorkbookDocument(path)
        data = document.read()
        self.assertTrue(data["truncated"])
        self.assertEqual(data["range"], "A1:XFD1048576")
        self.assertEqual(len(data["cells"][0]), 2000)
        self.assertEqual(data["cells"][0][0]["v"], "First")
        self.assertEqual(document.read(address="XFD1048576")["cells"][0][0]["v"], "Last")
        with self.assertRaisesRegex(OfficeEditError, "same shape"):
            document.apply(dict(type="set_values", range="A1:XFD1048576", values=[[1]], expected=[["First"]]))
        self.assertLessEqual(len(document.book.active._cells), 2001)

    def test_excel_images_do_not_reserialize_formulas_or_charts(self):
        path = self.root / "work/גיליון.xlsx"
        book = Workbook()
        sheet = book.active
        sheet.title = "נתונים"
        sheet.append([7, "=A1*2"])
        chart = BarChart()
        chart.add_data(Reference(sheet, min_row=1, max_row=1, min_col=1))
        sheet.add_chart(chart, "C3")
        sheet.add_image(SheetImage(BytesIO(self.old)), "D2")
        book.create_sheet("שני").add_image(SheetImage(BytesIO(self.old)), "A1")
        book.save(path)
        before = parts(path)
        rows = self.call(path, "read")["images"]
        self.assertEqual((rows[0]["sheet"], rows[0]["row"], rows[0]["col"]), ("נתונים", 2, 4))
        self.edit(path, self.replace(rows[0]))
        for name, content in parts(path).items():
            if name.startswith(("xl/charts/", "xl/worksheets/", "xl/workbook")):
                self.assertEqual(before[name], content)
        workbook = load_workbook(path)
        self.assertEqual(workbook.active["B1"].value, "=A1*2")
        self.assertEqual(len(workbook.active._charts), 1)
        self.assertEqual(workbook.active._images[0]._data(), self.new)
        self.assertEqual(workbook.worksheets[1]._images[0]._data(), self.old)
        workbook.close()

    def test_layout_keeps_shape_id_text_clicks_and_sets_complex_script_typeface(self):
        from pptx.oxml.ns import qn
        read = self.call(self.deck, "read")
        slide = read["slides"][0]
        target = slide["shapes"][0]
        self.assertEqual((target["left"], target["top"]), (8, 20))
        style = dict(font_name="Arial", font_size=22, bold=True, italic=False, underline=False, font_color="#234567",
                     fill_color="#fafafa", line_color="#CED4DE", line_width=1.25, direction="rtl", align="right",
                     vertical_align="middle", padding=6, line_spacing=1.15, wrap=True, space_before=3, space_after=2)
        ops = [
            dict(type="format_shape", slide=slide["slide"], shape=target["shape"], left=45, top=10, width=550, height=60,
                 layer="front", expected_text=target["text"], style=style),
            dict(type="set_background", slide=slide["slide"], style=dict(fill_color="#F2F3F5")),
            dict(type="add_text_box", slide=slide["slide"], text="כותרת עם MRI", left=80, top=260, width=420, height=80, style=style),
            dict(type="add_shape", slide=slide["slide"], left=15, top=240, width=30, height=30,
                 shape_type="rounded_rectangle", layer="back", style=dict(fill_color="#345678", line_color="none")),
        ]
        result = self.edit(self.deck, *ops, expected_version=read["version"])
        self.assertEqual(result["applied"], [op["type"] for op in ops])
        after = self.call(self.deck, "read")["slides"][0]
        self.assertEqual(after["shapes"][3]["shape"], target["shape"])
        self.assertEqual(after["shapes"][3]["text"], target["text"])
        self.assertEqual(after["shapes"][3]["style"]["line_color"], "#CED4DE")
        self.assertEqual(after["shapes"][4]["style"]["direction"], "rtl")
        self.assertEqual(after["shapes"][4]["style"]["font_size"], 22)
        self.assertEqual(after["shapes"][4]["style"]["align"], "right")
        actual = Presentation(self.deck).slides[0]
        self.assertEqual(actual.shapes[3].left, Pt(45))
        self.assertEqual((actual.shapes[3].width, actual.shapes[3].height), (Pt(550), Pt(60)))
        self.assertEqual(actual.shapes[3].text_frame.auto_size, MSO_AUTO_SIZE.NONE)
        self.assertEqual(actual.shapes[4].text_frame.auto_size, MSO_AUTO_SIZE.NONE)
        self.assertEqual(str(actual.background.fill.fore_color.rgb), "F2F3F5")
        self.assertEqual(actual.shapes[4].text, "כותרת עם MRI")
        self.assertEqual(actual.shapes[1].click_action.hyperlink.address, "https://example.invalid/keep")
        self.assertEqual(actual.shapes[1].image.blob, self.old)
        faces = list(actual.shapes[3]._element.iter(qn("a:cs")))
        self.assertTrue(faces and all(face.get("typeface") == "Arial" for face in faces))
        before = self.deck.read_bytes()
        with self.assertRaisesRegex(OfficeEditError, "changed"):
            self.edit(self.deck, *ops, expected_version=read["version"])
        self.assertEqual(self.deck.read_bytes(), before)

    def test_move_preserves_autofit_and_resize_preserves_shrink_text(self):
        doc = Presentation(self.deck)
        doc.slides[1].shapes[0].text_frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
        doc.save(self.deck)
        read = self.call(self.deck, "read")
        first, second = read["slides"]
        self.edit(self.deck,
                  dict(type="format_shape", slide=first["slide"], shape=first["shapes"][0]["shape"], top=42),
                  dict(type="format_shape", slide=second["slide"], shape=second["shapes"][0]["shape"], height=75),
                  expected_version=read["version"])
        actual = Presentation(self.deck)
        self.assertEqual(actual.slides[0].shapes[0].top, Pt(42))
        self.assertEqual(actual.slides[0].shapes[0].text_frame.auto_size, MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT)
        self.assertEqual(actual.slides[1].shapes[0].height, Pt(75))
        self.assertEqual(actual.slides[1].shapes[0].text_frame.auto_size, MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE)

    def test_invalid_geometry_and_unapproved_wording_change_abort_whole_batch(self):
        read = self.call(self.deck, "read")
        first = read["slides"][0]
        op = dict(type="format_shape", slide=first["slide"], shape=first["shapes"][0]["shape"], left=100)
        original = self.deck.read_bytes()
        for update in (dict(width=-1), dict(expected_text="other"), dict(text="Different"), dict(style={"fill_color":"rgb(1)"}),
                       dict(style={"font_size":0}), dict(style={"bold":"false"}), dict(shape=3987564)):
            with self.assertRaises(OfficeEditError):
                self.edit(self.deck, op, dict(op, **update), expected_version=read["version"])
            self.assertEqual(self.deck.read_bytes(), original)
        with self.assertRaises(OfficeEditError):
            self.edit(self.deck, op)
        self.edit(self.deck, dict(type="move_slide", slide=first["slide"], index=2), expected_version=read["version"])
        self.assertEqual(self.call(self.deck, "read")["slides"][1]["slide"], first["slide"])

    def test_word_tracked_body_picture_accept_and_reject(self):
        path = self.root / "work/מסמך.docx"
        for action in ("reject", "accept"):
            doc = Document()
            run = doc.add_paragraph().add_run("לפני")
            run.add_picture(BytesIO(self.old))
            run.add_text("אחרי")
            doc.add_picture(BytesIO(self.old))
            doc.save(path)
            original = self.call(path, "read")["images"]
            self.assertEqual(original[0]["paragraph"], 1)
            self.assertTrue(self.edit(path, self.replace(original[0]))["trackChanges"])
            pending = self.call(path, "read")
            self.assertEqual(pending["editorlmRevisions"], 2)
            self.assertEqual(pending["images"][0]["expected_image"], hashlib.sha256(self.new).hexdigest())
            self.assertEqual(pending["images"][1]["expected_image"], original[1]["expected_image"])
            self.call(path, "revisions", action=action)
            updated = Document(path)
            self.assertEqual(updated.paragraphs[0].text, "לפניאחרי")
            self.assertEqual(len(updated.inline_shapes), 2)
            check = self.call(path, "read")
            self.assertEqual(check["editorlmRevisions"], 0)
            self.assertEqual(check["images"][0]["expected_image"],
                             hashlib.sha256(self.new if action == "accept" else self.old).hexdigest())

    def test_word_untracked_header_update_preserves_body(self):
        path = self.root / "work/header.docx"
        doc = Document()
        doc.add_picture(BytesIO(self.old))
        doc.sections[0].header.paragraphs[0].add_run().add_picture(BytesIO(self.old))
        doc.save(path)
        before = parts(path)
        rows = self.call(path, "read", images_only=True)["images"]
        row = next(x for x in rows if x["section"].startswith("header"))
        with self.assertRaises(OfficeEditError):
            self.edit(path, self.replace(row))
        self.edit(path, self.replace(row), track_changes=False)
        self.assertEqual(parts(path)["word/document.xml"], before["word/document.xml"])
        self.assertEqual({x["expected_image"] for x in self.call(path, "read")["images"]},
                         {hashlib.sha256(data).hexdigest() for data in (self.new, self.old)})

    def test_wrong_stale_or_unreadable_inputs_leave_no_copy(self):
        before = self.deck.read_bytes()
        rows = self.call(self.deck, "read", images_only=True)["images"]
        (self.root / "work/not.jpg").write_bytes(b"invalid")
        (self.root / "outside.png").write_bytes(self.new)
        for image_path in ("../outside.png", "work/../outside.png", "work/not.jpg", ".editorlm/excluded/photo.png",
                           "work/not.jpg:stream", "https://example.invalid/image.png", "sources/no.png", "outside.png"):
            with self.assertRaises(OfficeEditError, msg=image_path):
                self.edit(self.deck, self.replace(rows[0], image_path=image_path))
        op = self.replace(rows[0])
        for other in (dict(op), self.replace(rows[1], expected_image="a"*64), self.replace(rows[1], slide=3),
                      {"type": "set_text"}, None):
            with self.assertRaises(OfficeEditError):
                self.edit(self.deck, op, other)
        self.assertEqual(self.deck.read_bytes(), before)
        self.assertEqual(sorted(p.name for p in self.deck.parent.iterdir()), ["not.jpg", self.deck.name])

    def test_open_or_concurrently_saved_presentation_never_overwritten(self):
        row = self.call(self.deck, "read")["images"][0]
        lock = self.deck.with_name("~$" + self.deck.name)
        lock.write_bytes(b"open")
        with self.assertRaises(OfficeEditError) as error:
            self.edit(self.deck, self.replace(row))
        self.assertEqual(error.exception.code, "office_image_open")
        lock.unlink()
        engine = pictures(self.deck, "powerpoint")
        engine.apply(self.root, [self.replace(row)], False)
        before = office.stat_key(self.deck)
        current = Presentation(self.deck)
        current.slides[0].shapes[0].text = "User edit"
        current.save(self.deck)
        with patch.object(office, "stat_key", return_value=before):
            with self.assertRaises(OfficeEditError):
                office.save_in_place(engine, self.deck, before)
        self.assertEqual(Presentation(self.deck).slides[0].shapes[0].text, "User edit")
        self.assertEqual(list(self.deck.parent.iterdir()), [self.deck])


if __name__ == "__main__":
    unittest.main()
