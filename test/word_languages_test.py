"""Real Markdown → HTML → DOCX in an isolated project, without opening Word."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from docx import Document
from docx.oxml.ns import qn

TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
import docx_creation

WORD = runpy.run_path(str(TOOLS / "finalize-word.py"))
TEMPLATES = TOOLS.parents[1] / "templates/defaults"
ARABIC = "التَّقْرِير"
HEBREW = "בְּדִיקָה"
NUMBER = "−١٢٬٣٤٥٫٦٠٪"
PRICE = "USD 1,234.50"


def visible(element):
    return "".join(n.text or "" for n in element.iter(qn("w:t")))


def paragraphs(doc):
    return [visible(p) for p in doc.element.iter(qn("w:p"))]


class WordLanguageTests(unittest.TestCase):
    def setUp(self):
        existing = Path.home() / "AppData/Local/EditorLM/runtime/pandoc-3.10.2/pandoc.exe"
        if not (os.environ.get("EDITORLM_PANDOC") or existing.is_file() or shutil.which("pandoc")):
            self.skipTest("Existing Pandoc unavailable")
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        for name in ["work", "sources/templates", ".editorlm/tools", ".editorlm/templates/defaults"]:
            (self.root / name).mkdir(parents=True)
        for name in ("finalize-document.py", "project_layout.py", "runtime_guard.py"):
            shutil.copyfile(TOOLS / name, self.root / ".editorlm/tools" / name)
        self.default = self.root / ".editorlm/templates/defaults/Hebrew-Template.dotx"
        shutil.copyfile(TEMPLATES / self.default.name, self.default)

    def generate(self, locale, title, template=None):
        settings = self.root / ".editorlm/PROJECT_SETTINGS.md"
        settings.write_text(f"---\nconversation_language: he\nartifact_language: {locale}\nocr_languages: fra\n---\n", encoding="utf-8")
        source = self.root / "work" / (title + ".md")
        local = self.root / "sources/details.txt"
        local.write_text(PRICE, encoding="utf-8")
        mixed = f"{title} «{ARABIC}» — {HEBREW} ({PRICE}) {NUMBER}"
        source.write_text(f"# {title}\n\n{mixed}\n\n| {title} | USD |\n|---|---|\n"
                          f"| {ARABIC} «re\u0301sume\u0301» | {NUMBER} |\n"
                          f"| Datos «{ARABIC}» | {HEBREW} ({PRICE}) |\n\n"
                          "[Ref 1](../sources/details.txt)\n", encoding="utf-8")
        existing = source.with_suffix(".docx")
        existing.write_bytes(b"preexisting document")
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        original = docx_creation.normalize_generated_docx
        imported = []

        def normalize(path, selected, *args, **kwargs):
            imported.append((selected, paragraphs(Document(path))))
            return original(path, selected, *args, **kwargs)

        args = ["finalize-word.py", "--project-root", str(self.root), "--source",
                source.relative_to(self.root).as_posix(), "--force-fallback", "--open-in", "none"]
        if template:
            args.extend(["--template", template.relative_to(self.root).as_posix()])
        output = io.StringIO()
        main = WORD["main"]
        with patch.object(sys, "argv", args), contextlib.redirect_stdout(output), \
                patch.object(docx_creation, "normalize_generated_docx", normalize), \
                patch.dict(main.__globals__, render_for_review=lambda *_: {"status": "unavailable", "visualVerified": False}):
            main()
        report = json.loads(output.getvalue())
        self.assertEqual(report["outputPath"], f"work/{title} (2).docx")
        doc = Document(self.root / report["outputPath"])
        self.assertEqual(len(imported), 1)
        self.assertEqual(imported[0][1], paragraphs(doc))
        self.assertIn(mixed, paragraphs(doc))
        self.assertEqual(before, {p: p.read_bytes() for p in before})
        if template:
            self.assertEqual(imported[0][0], template)
        for key in ("structure", "references", "directionality"):
            self.assertEqual(report["validation"][key]["status"], "passed", report)
        if imported[0][0]:
            self.assertEqual(report["validation"]["template"]["status"], "passed", report)
        self.assertEqual(report["validation"]["visual"]["status"], "not_checked")
        self.assertFalse(report["review"]["visualVerified"])
        return doc

    def check_run(self, paragraph, token, rtl, language=None):
        found = next((run for run in paragraph.runs if token in run.text), None)
        self.assertIsNotNone(found, (token, [r.text for r in paragraph.runs]))
        props = found._r.rPr
        self.assertEqual(props.find(qn("w:rtl")).get(qn("w:val")), "1" if rtl else "0")
        if language:
            self.assertEqual(props.find(qn("w:lang")).get(qn("w:bidi" if rtl else "w:val")), language)

    def test_project_writing_language_and_script_specific_runs(self):
        for locale, title, language in [("ar", "النتائج", "ar-SA"), ("es", "Revisión", "es-ES"),
                                        ("en", "Results", "en-US"), ("fr", "Résultats", "fr-FR"),
                                        ("he", "תוצאות", "he-IL")]:
            with self.subTest(locale=locale):
                doc = self.generate(locale, title)
                rtl = locale in ("ar", "he")
                self.assertEqual(doc.core_properties.language, locale)
                self.assertEqual(doc.paragraphs[0].style.name.lower(), "heading 1")
                self.check_run(doc.paragraphs[0], title, rtl, language)
                paragraph = doc.paragraphs[1]
                self.assertEqual(paragraph._p.pPr.find(qn("w:bidi")).get(qn("w:val")), "1" if rtl else "0")
                self.check_run(paragraph, ARABIC, True, "ar-SA")
                self.check_run(paragraph, HEBREW, True, "he-IL")
                self.check_run(paragraph, PRICE, False)
                self.check_run(paragraph, NUMBER, False)
                table = doc.tables[0]
                order = table._tbl.tblPr.find(qn("w:bidiVisual"))
                self.assertEqual(order is not None and order.get(qn("w:val"), "1") == "1", rtl)
                for row, column, flag in [(1, 0, "1"), (1, 1, "0"), (2, 0, "0"), (2, 1, "1")]:
                    cell = table.cell(row, column).paragraphs[0]
                    self.assertEqual(cell._p.pPr.find(qn("w:bidi")).get(qn("w:val")), flag)
                # Pandoc's Markdown reader composes the accent before DOCX generation.
                self.check_run(table.cell(1, 0).paragraphs[0], "résumé", False)
                self.check_run(table.cell(1, 1).paragraphs[0], NUMBER, False)
                self.check_run(table.cell(2, 0).paragraphs[0], ARABIC, True, "ar-SA")
                self.check_run(table.cell(2, 1).paragraphs[0], HEBREW, True, "he-IL")

    def test_selected_template_takes_precedence_and_remains_byte_identical(self):
        selected = self.root / "sources/templates/choix.docx"
        Document(TEMPLATES / "Hebrew-Template.docx").save(selected)
        doc = self.generate("Arabic", "الفحص", selected)
        self.check_run(doc.paragraphs[0], "الفحص", True, "ar-SA")


class WordRunTests(unittest.TestCase):
    def test_uncomposed_accents_and_vowels_are_preserved_by_run_segmentation(self):
        doc = Document()
        decomposed = "re\u0301sume\u0301"
        text = f"{ARABIC} «{decomposed}» {NUMBER} — {HEBREW}"
        paragraph = doc.add_paragraph(text)
        docx_creation.directional_runs(doc.element, "Arabic")
        self.assertEqual(paragraph.text, text)
        for token in (decomposed, NUMBER, ARABIC, HEBREW):
            self.assertTrue(any(token in r.text for r in paragraph.runs), token)


if __name__ == "__main__":
    unittest.main()
