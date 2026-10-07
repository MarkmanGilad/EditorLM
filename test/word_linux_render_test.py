"""Linux delivery keeps DOCX immutable and reports rendering honestly."""
import importlib.util
import pathlib
import sys
import tempfile
import io
import zipfile
import unittest
from unittest.mock import patch
from pypdf import PdfWriter
try:
    import pypdfium2  # Load native bindings before simulating a different platform.
except ImportError:
    pypdfium2 = None

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location("linux_word_tool", TOOLS / "finalize-word.py")
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


class LinuxWordRenderTests(unittest.TestCase):
    def test_generated_hebrew_table_has_rtl_column_order_without_changing_cell_text(self):
        from docx import Document
        from docx.oxml.ns import qn
        from docx_creation import directional_runs
        doc = Document(); table = doc.add_table(rows=1, cols=2)
        table.cell(0, 0).text = "נושא"; table.cell(0, 1).text = "כמות 3"
        before = [c.text for c in table.rows[0].cells]
        directional_runs(doc._element)
        self.assertEqual(table._tbl.tblPr.find(qn("w:bidiVisual")).get(qn("w:val")), "1")
        self.assertEqual([c.text for c in table.rows[0].cells], before)

    @unittest.skipIf(pypdfium2 is None, "PDFium required; also run in the provisioned Linux runtime")
    def test_linux_uses_writer_preserves_input_and_requires_visual_review(self):
        class Renderer:
            def __init__(self, directory, fail, **options): pass
            def render(self, source, directory):
                pdf = directory / "writer-fixture.pdf"
                writer = PdfWriter(); writer.add_blank_page(width=595, height=842)
                writer.write(pdf)
                return {"path": str(pdf), "renderer": "LibreOffice Writer", "rendererVersion": "26.8.0",
                        "revisionPolicy": "current-text-without-deletions", "linkPolicy": {"removedLinks": []}}
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); source = root / "test.docx"; source.write_bytes(b"preserved")
            with patch.object(sys, "platform", "linux"), patch("office_renderer.DocumentRenderer", Renderer), \
                    patch.object(tool, "export_word_pdf", side_effect=AssertionError("Word must not launch")):
                result = tool.render_for_review(root, source)
            self.assertEqual(source.read_bytes(), b"preserved")
            self.assertEqual(result["renderer"], "LibreOffice Writer")
            self.assertEqual(result["status"], "ready_for_review")
            self.assertFalse(result["visualVerified"])
            self.assertEqual(result["pageCount"], 1)
            self.assertTrue((root / result["pages"][0]["imagePath"]).is_file())

    def test_missing_linux_renderer_is_unavailable_not_verified(self):
        def unavailable(directory, fail, **options): fail("office_renderer_missing")
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); source = root / "test.docx"; source.write_bytes(b"preserved")
            with patch.object(sys, "platform", "linux"), patch("office_renderer.DocumentRenderer", unavailable):
                result = tool.render_for_review(root, source)
            self.assertEqual(result["reason"], "office_renderer_missing")
            self.assertEqual(result["status"], "unavailable")
            self.assertFalse(result["visualVerified"])
            self.assertNotIn("pdfPath", result)
            self.assertEqual(source.read_bytes(), b"preserved")

    def test_template_detaches_only_from_private_review_copy_and_external_images_stay_blocked(self):
        from office_renderer import prepare_document_copy
        original = (TOOLS.parent.parent.parent / "resources/templates/defaults/Hebrew-Template.docx").read_bytes()
        def fail(reason): raise ValueError(reason)
        with self.assertRaisesRegex(ValueError, "office_external_reference"):
            prepare_document_copy(original, fail)
        prepared, policy = prepare_document_copy(original, fail, detach_template=True)
        self.assertTrue(any(x.get("kind") == "attachedTemplate" for x in policy["removedLinks"]))
        with zipfile.ZipFile(io.BytesIO(prepared)) as package:
            self.assertNotIn(b"attachedTemplate", package.read("word/settings.xml"))
        self.assertEqual((TOOLS.parent.parent.parent / "resources/templates/defaults/Hebrew-Template.docx").read_bytes(), original)
        modified = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(original)) as source, zipfile.ZipFile(modified, "w") as target:
            for member in source.infolist():
                data = source.read(member)
                if member.filename == "word/_rels/settings.xml.rels":
                    data = data.replace(b"relationships/attachedTemplate", b"relationships/image")
                target.writestr(member, data)
        with self.assertRaisesRegex(ValueError, "office_external_reference"):
            prepare_document_copy(modified.getvalue(), fail, detach_template=True)

    def test_windows_keeps_word_export_path(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); source = root / "test.docx"; source.write_bytes(b"preserved")
            with patch.object(sys, "platform", "win32"), \
                    patch.object(tool, "export_word_pdf", return_value="word_pdf_export_failed") as word, \
                    patch("office_renderer.DocumentRenderer", side_effect=AssertionError("Writer must not launch")):
                result = tool.render_for_review(root, source)
            word.assert_called_once()
            self.assertEqual(result["reason"], "word_pdf_export_failed")
            self.assertFalse(result["visualVerified"])


if __name__ == "__main__": unittest.main()
