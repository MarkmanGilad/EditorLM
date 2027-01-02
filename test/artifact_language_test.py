"""Local language settings and mixed-script first-document tests. All material is synthetic."""
import os
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import unittest
from urllib.parse import quote

TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
import evidence_pdf
from document_validation import validate_document
from project_layout import artifact_language

FINALIZE = runpy.run_path(str(TOOLS / "finalize-document.py"))
WORD = runpy.run_path(str(TOOLS / "finalize-word.py"))
LANGUAGES = {
    "ar": ("Arabic", "ملخص التقرير", "صفحة المصدر", "العودة إلى الفهرس"),
    "en": ("English", "Report summary", "source page", "Contents"),
    "es": ("Spanish", "Resumen del informe", "página de origen", "Volver al índice"),
    "fr": ("French", "Résumé du rapport", "page source", "Sommaire"),
    "he": ("Hebrew", "סיכום הדוח", "עמוד מקור", "חזרה לתוכן העניינים"),
}
QUOTE = "تقرير ٢٠٢٧ — סעיף 3 (USD 1,234.50)"


class ArtifactLanguageTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        for name in (".editorlm", "work", "sources"):
            (self.root / name).mkdir()
        self.settings = self.root / ".editorlm/PROJECT_SETTINGS.md"

    def choose(self, language):
        self.settings.write_text(f"---\nconversation_language: fr\nartifact_language: {language}\n"
                                 "ocr_languages: ara\nlayout_version: 2\n---\n", encoding="utf-8")

    def test_current_project_names_and_codes_are_read_without_writes(self):
        self.assertEqual(artifact_language(self.root), "English")
        self.assertTrue(WORD["use_hebrew_template"](self.root, QUOTE))
        for code, (name, title, _, _) in LANGUAGES.items():
            for value in (name, code):
                with self.subTest(language=value):
                    self.choose(value)
                    before = self.settings.read_bytes()
                    self.assertEqual(FINALIZE["artifact_language"](self.root), name)
                    self.assertEqual(evidence_pdf.language(self.root), name)
                    self.assertEqual(WORD["use_hebrew_template"](self.root, title), code == "he")
                    self.assertEqual(WORD["use_hebrew_template"](self.root, title + QUOTE), code not in ("ar", "es"))
                    template = FINALIZE["html_template"](name)
                    self.assertIn(f'<html lang="{code}"', template)
                    self.assertEqual('dir="rtl"' in template, code in ("ar", "he"))
                    self.assertIn("unicode-bidi:plaintext", template)
                    self.assertEqual(self.settings.read_bytes(), before)

    def test_unknown_empty_or_conflicting_values_are_never_rewritten(self):
        for value in ("de", "", "es\nartifact_language: he", "ar-EG"):
            with self.subTest(language=value):
                self.choose(value)
                before = self.settings.read_bytes()
                with self.assertRaisesRegex(ValueError, "project_settings_invalid"):
                    artifact_language(self.root)
                with self.assertRaisesRegex(evidence_pdf.EvidenceError, "project_settings_invalid"):
                    evidence_pdf.language(self.root)
                self.assertEqual(self.settings.read_bytes(), before)

    def test_packet_headings_pages_and_back_links_preserve_stable_targets(self):
        source = "sources/أرقام & résultats.pdf"
        page = dict(sourcePath=source, pageNumber=73, reason=QUOTE)
        for code, (name, title, page_label, back_label) in LANGUAGES.items():
            with self.subTest(language=code):
                group = dict(id="r", pages=[page], title=title, summary=QUOTE)
                targets = {"r/1": 3, "toc": 1}
                cover = evidence_pdf.covers_html([group], self.root, name)[0].read_text(encoding="utf-8")
                direction = "rtl" if code in ("ar", "he") else "ltr"
                self.assertIn(f'<html lang="{code}" dir="{direction}">', cover)
                self.assertIn(QUOTE, cover)
                index = evidence_pdf.index_html(title, [group], targets, {source: {"title": title}}, name)
                self.assertIn(f"{page_label} 73", index)
                self.assertIn("أرقام &amp; résultats.pdf", index)
                self.assertIn(f'href="{evidence_pdf.URI_PREFIX}r/1"', index)
                group["documents"] = [dict(title=title, occurrences=[1], summary=QUOTE, dateType="visit",
                                           date="2027-01-02", sourceLabel=title)]
                section = evidence_pdf.section_html(group, targets, name)
                self.assertIn(back_label, section)
                self.assertIn(f'href="{evidence_pdf.URI_PREFIX}toc">1</a>', section)
                self.assertIn(f'href="{evidence_pdf.URI_PREFIX}r/1">3</a>', section)
                self.assertIn('dir="ltr">73</td>', section)
                self.assertIn(QUOTE, section)

    def test_real_pandoc_markdown_to_html_and_local_links(self):
        configured = os.environ.get("EDITORLM_PANDOC")
        installed = Path.home() / "AppData/Local/EditorLM/runtime" / ("pandoc-" + FINALIZE["PANDOC_VERSION"]) / "pandoc.exe"
        if not (configured or installed.is_file() or shutil.which("pandoc")):
            self.skipTest("Existing Pandoc unavailable; no download attempted")
        source = self.root / "sources/تقرير – rapport ٢٠٢٧.txt"
        source.write_text(QUOTE, encoding="utf-8")
        reference = "../sources/" + quote(source.name)
        for code, (_, title, label, _) in LANGUAGES.items():
            with self.subTest(language=code):
                self.choose(code)
                brief = self.root / "work" / (title + ".md")
                brief.write_text(f"# {title}\n\n{QUOTE}\n\n[{label}]({reference})\n\n"
                                 f"| {title} | USD |\n|---|---|\n| ٢٠٢٧ | 1,234.50 |\n", encoding="utf-8")
                before = brief.read_bytes()
                output = brief.with_suffix(".html")
                FINALIZE["render_html"](self.root, brief, output)
                html = output.read_text(encoding="utf-8")
                self.assertIn(f'<html lang="{code}"', html)
                self.assertIn("<table", html)
                self.assertIn(QUOTE, html)
                self.assertIn(reference, html)
                report = validate_document(self.root, output, "html")
                self.assertEqual(report["validation"]["references"]["status"], "passed")
                self.assertFalse(report["review"]["visualVerified"])
                self.assertEqual(brief.read_bytes(), before)
                self.assertEqual(source.read_text(encoding="utf-8"), QUOTE)


if __name__ == "__main__":
    unittest.main()
