"""Read-only active DOCX delivery guarantees, with no installed Word required."""
import sys
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
from docx_validation import validate_docx, validate_structure

TEMPLATE = Path(__file__).resolve().parents[1] / "resources/templates/defaults/Hebrew-Template.docx"


def element(tag, **attributes):
    node = OxmlElement(tag)
    for key, value in attributes.items():
        node.set(qn("w:" + key), str(value))
    return node


def directional_run(paragraph, text, rtl):
    run = paragraph.add_run(text)
    props = run._r.get_or_add_rPr()
    props.append(element("w:rtl", val="1" if rtl else "0"))
    props.append(element("w:lang", val="he-IL" if rtl else "en-US"))
    return run


class DocxValidationTests(unittest.TestCase):
    def test_managed_template_has_no_footer_path_and_user_filename_field_stays_ltr(self):
        # The managed template no longer prints a local path; user templates keep the LTR rule.
        with zipfile.ZipFile(TEMPLATE) as package:
            self.assertFalse(any("footer" in name for name in package.namelist() if name != "word/footnotes.xml"))
            self.assertNotIn("FILENAME", package.read("word/document.xml").decode())
        footer = self.document.sections[0].footer
        footer.is_linked_to_previous = False
        paragraph = footer.paragraphs[0]
        run = paragraph.add_run()._r
        instruction = OxmlElement("w:instrText"); instruction.text = "FILENAME"; run.append(instruction)
        props = paragraph._p.get_or_add_pPr()
        for style in props.findall(qn("w:pStyle")): props.remove(style)
        props.append(element("w:bidi", val="0")); props.append(element("w:jc", val="left"))
        self.assertEqual(self.check()["structure"]["status"], "passed")
        props.find(qn("w:bidi")).set(qn("w:val"), "1")
        result = self.check()
        self.assertEqual(result["structure"]["status"], "failed")
        self.assertIn("FILENAME", result["structure"]["reason"])

    def test_template_comparison_ignores_xml_serialization_only(self):
        with zipfile.ZipFile(TEMPLATE) as original, zipfile.ZipFile(self.path, "w") as output:
            for entry in original.infolist():
                data = original.read(entry.filename)
                if entry.filename.endswith(".xml"):
                    root = ET.fromstring(data)
                    for node in root.iter():
                        attrs = list(node.attrib.items())[::-1]
                        node.attrib.clear(); node.attrib.update(attrs)
                    ET.indent(root)
                    data = ET.tostring(root, encoding="utf-8")
                output.writestr(entry, data)
        self.assertTrue(validate_structure(TEMPLATE, self.path))

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = Path(self.folder.name) / "external.docx"
        self.document = Document(TEMPLATE)

    def check(self):
        self.document.save(self.path)
        before, template_before = self.path.read_bytes(), TEMPLATE.read_bytes()
        result = validate_docx(self.path, TEMPLATE)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(TEMPLATE.read_bytes(), template_before)
        return result

    def test_inherited_bidi_mixed_runs_and_table_cells(self):
        p = self.document.add_paragraph()
        directional_run(p, "כאב ", True)
        directional_run(p, "MRI D5-D6", False)
        table = self.document.add_table(rows=1, cols=2)
        directional_run(table.cell(0, 0).paragraphs[0], "בדיקה", True)
        table.cell(0, 1).text = "42"
        result = self.check()
        self.assertEqual(result["directionality"]["status"], "passed", result)
        self.assertEqual(result["template"]["status"], "passed")

    def test_direct_ltr_override_and_missing_run_metadata_fail(self):
        p = self.document.add_paragraph("עברית MRI")
        p._p.get_or_add_pPr().append(element("w:bidi", val="0"))
        result = self.check()
        self.assertEqual(result["directionality"]["status"], "failed")
        self.assertTrue(any("separate LTR" in item for item in result["directionality"]["findings"]))

    def test_two_restarted_lists_reuse_template_abstract_numbering(self):
        numbering = self.document.part.numbering_part.element
        abstract = next(e for e in numbering.findall(qn("w:abstractNum"))
                        if e.find(qn("w:lvl") + "/" + qn("w:numFmt")).get(qn("w:val")) == "decimal")
        maximum = max(int(e.get(qn("w:numId"))) for e in numbering.findall(qn("w:num")))
        for number in (maximum + 1, maximum + 2):
            instance = element("w:num", numId=number)
            instance.append(element("w:abstractNumId", val=abstract.get(qn("w:abstractNumId"))))
            override = element("w:lvlOverride", ilvl=0)
            override.append(element("w:startOverride", val=1))
            instance.append(override); numbering.append(instance)
            p = self.document.add_paragraph()
            directional_run(p, "פריט", True)
            props = element("w:numPr")
            props.append(element("w:ilvl", val=0)); props.append(element("w:numId", val=number))
            p._p.get_or_add_pPr().append(props)
        result = self.check()
        self.assertEqual(result["structure"]["status"], "passed", result)
        self.assertEqual(result["template"]["status"], "passed", result)
        # A document-only restart value is preserved, not a template change.
        override[-1].set(qn("w:val"), "2")
        self.assertEqual(self.check()["template"]["status"], "passed")
        abstract.find(qn("w:lvl") + "/" + qn("w:numFmt")).set(qn("w:val"), "upperRoman")
        result = self.check()
        self.assertEqual(result["template"]["status"], "failed")
        self.assertIn("changed abstract numbering definition", result["template"]["reason"])

    def test_document_only_styles_must_be_used_and_never_change_template_styles(self):
        from docx.enum.style import WD_STYLE_TYPE
        style = self.document.styles.add_style("Added Code", WD_STYLE_TYPE.CHARACTER)
        style.font.name = "Courier New"
        self.document.add_paragraph().add_run("code", style="Added Code")
        result = self.check()
        self.assertEqual(result["template"]["status"], "passed", result)
        self.assertEqual([s["name"] for s in result["template"]["addedStyles"]], ["Added Code"])
        self.document.styles.add_style("Unused Extra", WD_STYLE_TYPE.PARAGRAPH)
        result = self.check()
        self.assertEqual(result["template"]["status"], "failed")
        self.assertIn("unused added style", result["template"]["reason"])

    def test_missing_numbering_definition_fails(self):
        p = self.document.add_paragraph("List item")
        props = element("w:numPr"); props.append(element("w:numId", val=999999))
        p._p.get_or_add_pPr().append(props)
        result = self.check()
        self.assertEqual(result["structure"]["status"], "failed")
        self.assertIn("Missing native numbering", result["structure"]["reason"])

    def test_bookmarks_missing_relationships_and_external_checks(self):
        p = self.document.add_paragraph("Target")
        p._p.append(element("w:bookmarkStart", id=90, name="target"))
        p._p.append(element("w:bookmarkEnd", id=90))
        link = element("w:hyperlink", anchor="target"); p._p.append(link)
        self.assertEqual(self.check()["references"]["status"], "passed")
        link.set(qn("w:anchor"), "missing")
        self.assertEqual(self.check()["references"]["status"], "failed")
        link.set(qn("r:id"), "missing-relationship")
        self.assertEqual(self.check()["references"]["status"], "failed")
        reference = self.document.part.relate_to("https://example.invalid/evidence", RT.HYPERLINK, is_external=True)
        link.set(qn("r:id"), reference)
        result = self.check()
        self.assertEqual(result["references"]["status"], "not_checked")
        self.assertEqual(result["visual"]["status"], "not_checked")

    def test_changed_template_and_style_cycle_fail(self):
        self.document.styles["Normal"].font.bold = True
        self.assertEqual(self.check()["template"]["status"], "failed")
        style = self.document.styles["Normal"].element
        style.append(element("w:basedOn", val=style.get(qn("w:styleId"))))
        self.document.add_paragraph("Body")
        self.assertEqual(self.check()["structure"]["status"], "failed")


if __name__ == "__main__":
    unittest.main()
