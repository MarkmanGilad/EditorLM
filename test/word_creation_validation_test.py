"""Exercise the active creation/publishing boundary without requiring Word COM."""
import contextlib
import io
import json
import os
import pathlib
import runpy
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from subprocess import CompletedProcess
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))


class WordCreationValidationTests(unittest.TestCase):
    def test_prepare_untagged_docx_and_dotx_preserves_every_document_part(self):
        main = runpy.run_path(str(TOOLS / "finalize-word.py"))["main"]
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); (root / "sources/templates").mkdir(parents=True)
            original = root / "sources/templates/pleading.docx"
            doc = Document(); doc.add_paragraph("Claimants", style="Title")
            doc.add_table(rows=2, cols=2).cell(0, 0).text = "Representatives"
            doc.sections[0].header.paragraphs[0].text = "Header"
            doc.add_paragraph("Defendants"); doc.add_paragraph("Claim body")
            doc.save(original)
            for suffix in ("docx", "dotx"):
                template = root / ("sources/templates/chosen." + suffix)
                with zipfile.ZipFile(original) as package, zipfile.ZipFile(template, "w") as target:
                    for entry in package.infolist():
                        data = package.read(entry)
                        if suffix == "dotx" and entry.filename == "[Content_Types].xml":
                            data = data.replace(b"wordprocessingml.document.main+xml", b"wordprocessingml.template.main+xml")
                        target.writestr(entry, data)
                before = template.read_bytes()
                args = ["finalize-word.py", "--project-root", str(root), "--prepare-template", "--source", template.relative_to(root).as_posix(), "--output", "work/" + suffix + ".docx", "--open-in", "none"]
                stream = io.StringIO()
                with patch.object(sys, "argv", args), contextlib.redirect_stdout(stream): main()
                result = json.loads(stream.getvalue())
                self.assertEqual(result["status"], "prepared_for_editing")
                self.assertFalse(result["visualVerified"])
                output = root / result["outputPath"]
                self.assertEqual(template.read_bytes(), before)
                with zipfile.ZipFile(original) as expected, zipfile.ZipFile(output) as actual:
                    self.assertEqual(expected.namelist(), actual.namelist())
                    for entry in expected.namelist(): self.assertEqual(expected.read(entry), actual.read(entry), entry)
                self.assertEqual(Document(output).tables[0].cell(0, 0).text, "Representatives")
                saved = output.read_bytes()
                with patch.object(sys, "argv", args), self.assertRaisesRegex(ValueError, "already exists"): main()
                self.assertEqual(output.read_bytes(), saved)
            prepare = main.__globals__["prepare_template"]
            for target in ("sources/changed.docx", "work/../changed.docx", "/outside.docx"):
                with self.assertRaises(ValueError): prepare(root, original, target)

    def test_dot_is_rejected_before_conversion_without_changing_original(self):
        main = runpy.run_path(str(TOOLS / "finalize-word.py"))["main"]
        def unexpected(*_):
            self.fail("DOT input must fail before any conversion or publication")
        for name in ("powershell_word", "html_from_source", "fallback", "render_for_review"):
            main.__globals__[name] = unexpected
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder); (root / "work").mkdir(); (root / "sources").mkdir()
            (root / "work/input.html").write_text("<p>Test</p>", encoding="utf-8")
            for name in ("selected.dot", "uppercase.DOT"):
                template = root / "sources" / name
                template.write_bytes(b"protected original")
                with patch.object(sys, "argv", ["finalize-word.py", "--project-root", str(root), "--source", "work/input.html", "--template", "sources/" + name, "--open-in", "none"]):
                    with self.assertRaisesRegex(ValueError, "word_template_dot_requires_conversion"):
                        main()
                self.assertEqual(template.read_bytes(), b"protected original")
                self.assertFalse((root / "work/input.docx").exists())

    def test_pandoc_version_accepts_whitespace_suffix_and_rejects_other_versions(self):
        module = runpy.run_path(str(TOOLS / "finalize-word.py"))
        version = module["PANDOC_VERSION"]
        with tempfile.TemporaryDirectory() as folder:
            executable = pathlib.Path(folder) / "pandoc.exe"
            executable.touch()
            with patch.dict(os.environ, {"EDITORLM_PANDOC": str(executable)}), patch("shutil.which", return_value=None):
                for suffix in ("", "\nFeatures: test", " (build details)", "\t(build details)"):
                    with self.subTest(suffix=suffix), patch("subprocess.run", return_value=CompletedProcess([], 0, f"pandoc {version}{suffix}")):
                        self.assertEqual(module["pandoc"](), str(executable))
                for output, code in ((f"pandoc {version}0", 0), (f"pandoc {version}-other", 0), ("pandoc 0.0.0", 0), (f"pandoc {version}", 1)):
                    with self.subTest(output=output, code=code), patch("subprocess.run", return_value=CompletedProcess([], code, output)):
                        with self.assertRaisesRegex(RuntimeError, "requires Pandoc"):
                            module["pandoc"]()

    def test_real_pandoc_preserves_template_text_and_native_lists(self):
        executable = pathlib.Path(os.environ.get("EDITORLM_PANDOC", str(pathlib.Path(os.environ.get("LOCALAPPDATA", "")) / "EditorLM/runtime/pandoc-3.10.2/pandoc.exe")))
        if not executable.is_file():
            self.skipTest("Existing Pandoc 3.10.2 unavailable; no installation attempted")
        main = runpy.run_path(str(TOOLS / "finalize-word.py"))["main"]
        main.__globals__["pandoc"] = lambda: str(executable.resolve())
        main.__globals__["render_for_review"] = lambda *_: {"status": "unavailable", "reason": "test_no_renderer", "visualVerified": False}
        previous = sys.argv
        try:
            with tempfile.TemporaryDirectory() as folder:
                root = pathlib.Path(folder); (root / "work").mkdir(); (root / "sources/templates").mkdir(parents=True)
                template = root / "sources/templates/selected.dotx"
                original = (TOOLS.parents[1] / "templates/defaults/Hebrew-Template.dotx").read_bytes()
                template.write_bytes(original)
                source = root / "work/input.html"
                source.write_text('<html lang="he" dir="rtl"><body><h1>כותרת</h1><p>עברית <strong>מודגש</strong> MRI <a href="https://example.invalid/evidence">קישור</a></p><ol><li>ראשון</li><li>שני</li></ol><p>ביניים</p><ol><li>חדש</li></ol><table><tr><td>תא</td><td>42</td></tr></table><ul><li>תבליט</li></ul></body></html>', encoding="utf-8")
                original_source = source.read_bytes()
                def invoke(output):
                    sys.argv = ["finalize-word.py", "--project-root", str(root), "--source", "work/input.html",
                                "--output", "work/" + output, "--template", "sources/templates/selected.dotx", "--force-fallback", "--open-in", "none"]
                    out = io.StringIO()
                    with contextlib.redirect_stdout(out): main()
                    return json.loads(out.getvalue())
                report = invoke("result.docx")
                for name in ("structure", "template", "directionality"):
                    self.assertEqual(report["validation"][name]["status"], "passed", report)
                self.assertEqual(report["validation"]["references"]["status"], "not_checked")
                self.assertFalse(report["review"]["visualVerified"])
                document = Document(root / "work/result.docx")
                text = "".join(e.text or "" for e in document.element.iter(qn("w:t")))
                for expected in ("כותרת", "עברית", "מודגש", "MRI", "קישור", "ראשון", "שני", "חדש", "תא", "42"):
                    self.assertIn(expected, text)
                self.assertEqual(len(document.tables), 1)
                self.assertTrue(any(e.tag == qn("w:b") for e in document.element.iter()))
                self.assertTrue(any(r.target_ref == "https://example.invalid/evidence" for r in document.part.rels.values()))
                lists = [e.get(qn("w:val")) for e in document.element.iter(qn("w:numId"))]
                self.assertEqual(len(lists), 4)
                self.assertNotEqual(lists[2], lists[3])
                self.assertEqual(document.paragraphs[0].style.name.lower(), "heading 1")
                self.assertIsNone(document.paragraphs[0]._p.pPr.find(qn("w:jc")))
                self.assertEqual(lists[0], lists[1]); self.assertNotEqual(lists[1], lists[2])
                self.assertEqual(source.read_bytes(), original_source)
                for unsupported in ('<h5>סגנון חסר</h5>', '<ol start="3"><li>התחלה לא נתמכת</li></ol>'):
                    source.write_text(unsupported, encoding="utf-8")
                    with self.assertRaises(ValueError): invoke("rejected.docx")
                    self.assertFalse((root / "work/rejected.docx").exists())
                self.assertEqual(template.read_bytes(), original)
        finally:
            sys.argv = previous

    def test_creation_publishes_only_after_validation(self):
        main = runpy.run_path(str(TOOLS / "finalize-word.py"))["main"]
        state = {"broken": False, "renders": 0}
        def create(_html, output, _template):
            document = Document()
            paragraph = document.add_paragraph("Generated content")
            if state["broken"]:
                link = OxmlElement("w:hyperlink")
                link.set(qn("w:anchor"), "absent-bookmark")
                paragraph._p.append(link)
            document.save(output)
        def render(*_):
            state["renders"] += 1
            return {"status": "unavailable", "reason": "test_no_renderer", "visualVerified": False}
        main.__globals__["powershell_word"] = create
        main.__globals__["render_for_review"] = render
        previous = sys.argv
        try:
            with tempfile.TemporaryDirectory() as folder:
                root = pathlib.Path(folder); (root / "work").mkdir()
                source = root / "work/input.html"
                source.write_text("<p>Generated content</p>", encoding="utf-8")
                original = source.read_bytes()
                def invoke(name):
                    sys.argv = ["finalize-word.py", "--project-root", str(root), "--source", "work/input.html",
                                "--output", "work/" + name, "--open-in", "none"]
                    out = io.StringIO()
                    with contextlib.redirect_stdout(out): main()
                    return json.loads(out.getvalue())
                result = invoke("valid.docx")
                self.assertEqual(result["validation"]["structure"]["status"], "passed")
                self.assertEqual(result["validation"]["references"]["status"], "passed")
                self.assertEqual(result["validation"]["template"]["status"], "not_checked")
                self.assertFalse(result["review"]["visualVerified"])
                valid_bytes = (root / "work/valid.docx").read_bytes()
                state["broken"] = True
                with self.assertRaisesRegex(RuntimeError, "no output was published.*references"):
                    invoke("broken.docx")
                self.assertFalse((root / "work/broken.docx").exists())
                self.assertEqual(state["renders"], 1)
                self.assertEqual((root / "work/valid.docx").read_bytes(), valid_bytes)
                self.assertEqual(source.read_bytes(), original)
                def invalid_package(_html, output, _template):
                    with zipfile.ZipFile(output, "w") as package:
                        package.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
                        package.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>')
                main.__globals__["powershell_word"] = invalid_package
                with self.assertRaisesRegex(RuntimeError, "no output was published.*structure"):
                    invoke("invalid-package.docx")
                self.assertFalse((root / "work/invalid-package.docx").exists())
        finally:
            sys.argv = previous


if __name__ == "__main__":
    unittest.main()
