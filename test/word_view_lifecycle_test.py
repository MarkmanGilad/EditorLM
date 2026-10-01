"""Regression checks for repeated review, viewer timeout and localized styles."""
import contextlib
import io
import json
import pathlib
import runpy
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from docx import Document
from docx.oxml.ns import qn
from lxml import etree as XML

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))


class WordViewLifecycleTests(unittest.TestCase):
    def test_eight_default_reviews_do_not_open_word_and_explicit_open_reuses_boundary(self):
        main = runpy.run_path(str(TOOLS / "finalize-word.py"))["main"]
        namespace = main.__globals__
        opened = []
        namespace["open_in_word"] = lambda path: opened.append(path)
        namespace["render_for_review"] = lambda *_: {"status": "ready_for_review", "visualVerified": False}
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); (root / "work").mkdir()
            Document().save(root / "work/test.docx")
            args = ["finalize-word.py", "--project-root", str(root), "--source", "work/test.docx", "--render-only"]
            for _ in range(8):
                with patch.object(sys, "argv", args), contextlib.redirect_stdout(io.StringIO()) as output:
                    main()
                self.assertEqual(json.loads(output.getvalue())["viewing"]["status"], "not_opened")
            self.assertEqual(opened, [])
            with patch.object(sys, "argv", args + ["--open-in", "word"]), contextlib.redirect_stdout(io.StringIO()):
                main()
            self.assertEqual(len(opened), 1)

    def test_failed_validation_never_opens_even_when_requested(self):
        main = runpy.run_path(str(TOOLS / "finalize-word.py"))["main"]
        main.__globals__["open_in_word"] = lambda _: self.fail("Invalid intermediate was opened")
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); (root / "work").mkdir()
            document = Document(); document.add_paragraph("broken")
            document.save(root / "work/test.docx")
            import docx_validation
            with patch.object(docx_validation, "validate_docx", return_value={"sourceSha256": __import__('hashlib').sha256((root / "work/test.docx").read_bytes()).hexdigest(), "structure": {"status": "failed"}}), patch.object(sys, "argv", ["tool", "--project-root", str(root), "--source", "work/test.docx", "--render-only", "--open-in", "word"]), contextlib.redirect_stdout(io.StringIO()) as output:
                main()
            self.assertEqual(json.loads(output.getvalue())["viewing"]["status"], "not_opened")

    def test_open_timeout_is_a_viewing_failure_not_a_lost_deliverable(self):
        function = runpy.run_path(str(TOOLS / "finalize-word.py"))["open_in_word"]
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / "test.docx"; path.write_bytes(b"unchanged")
            function.__globals__["run_word_script"] = lambda *_: (_ for _ in ()).throw(subprocess.TimeoutExpired("worker", 30))
            # Windows branch is tested without starting real Word.
            with patch.object(function.__globals__["os"], "name", "nt"):
                with self.assertRaisesRegex(RuntimeError, "timed out"):
                    function(path)
            self.assertEqual(path.read_bytes(), b"unchanged")

    def test_timeout_cleanup_uses_owned_identity_and_respects_handoff(self):
        function = runpy.run_path(str(TOOLS / "finalize-word.py"))["run_word_script"]
        for handoff in (False, True):
            seen = []
            def run(command, **kwargs):
                script = pathlib.Path(command[-1]); seen.append(script.name)
                if script.name == "cleanup.ps1":
                    cleanup = script.read_text(encoding="utf-8-sig")
                    self.assertIn("StartTime.ToFileTimeUtc().ToString() -eq $lease.started", cleanup)
                    self.assertIn("Stop-Process -Id $process.Id", cleanup)
                    return subprocess.CompletedProcess(command, 0)
                (script.parent / "owned.json").write_text('{"pid":42,"started":"1"}')
                if handoff: (script.parent / "handed-off").touch()
                raise subprocess.TimeoutExpired(command, 1)
            with patch("subprocess.run", side_effect=run):
                with self.assertRaises(subprocess.TimeoutExpired): function("test", 1)
            self.assertEqual(seen, ["word.ps1"] if handoff else ["word.ps1", "cleanup.ps1"])

    def test_converter_style_ids_map_to_existing_same_type_template_styles(self):
        from docx_creation import normalize_generated_docx
        template = TOOLS.parents[1] / "templates/defaults/Hebrew-Template.dotx"
        protected = template.read_bytes()
        with tempfile.TemporaryDirectory() as folder:
            generated = pathlib.Path(folder) / "generated.docx"
            doc = Document(); doc.add_paragraph("כותרת MRI", style="Heading 1"); doc.save(generated)
            normalize_generated_docx(generated, template)
            with zipfile.ZipFile(generated) as archive:
                root = XML.fromstring(archive.read("word/document.xml"))
                heading = next(root.iter(qn("w:pStyle")))
                self.assertEqual(heading.get(qn("w:val")), "10")
                self.assertEqual(archive.read("word/styles.xml"), zipfile.ZipFile(template).read("word/styles.xml"))
            self.assertEqual(template.read_bytes(), protected)


if __name__ == "__main__":
    unittest.main()
