"""Style, layout and list mismatches are resolved in the generated document and reported."""
import pathlib
import re
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from lxml import etree as XML

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
import docx_creation
from docx_creation import normalize_generated_docx
from docx_validation import validate_docx

MANAGED = TOOLS.parents[1] / "templates/defaults/Hebrew-Template.dotx"


def user_template(folder, transform):
    """A user template variant built from the managed one; the managed file is only read."""
    target = pathlib.Path(folder) / "user.dotx"
    with zipfile.ZipFile(MANAGED) as source, zipfile.ZipFile(target, "w") as copy:
        for entry in source.infolist():
            data = source.read(entry)
            if entry.filename == "word/styles.xml": data = transform(data.decode()).encode()
            copy.writestr(entry, data)
    return target


def without_styles(styles, *ids):
    for style_id in ids:
        styles = re.sub(r'<w:style [^>]*w:styleId="%s".*?</w:style>' % re.escape(style_id), "", styles, flags=re.S)
    return styles


def styled(path, name):
    with zipfile.ZipFile(path) as package:
        styles = XML.fromstring(package.read("word/styles.xml"))
    return next(s for s in styles.iter(qn("w:style")) if s.find(qn("w:name")).get(qn("w:val")).lower() == name.lower())


class WordResolutionTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(); self.addCleanup(self.folder.cleanup)
        self.generated = pathlib.Path(self.folder.name) / "generated.docx"
        self.protected = MANAGED.read_bytes()

    def tearDown(self):
        self.assertEqual(MANAGED.read_bytes(), self.protected)

    def generate(self):
        document = Document()
        document.add_paragraph("כותרת חמש", style="Heading 5")
        paragraph = document.add_paragraph("עברית ")
        paragraph.add_run("מודגש", style="Strong"); paragraph.add_run(" נטוי", style="Emphasis")
        document.add_paragraph("ציטוט", style="Quote")
        document.save(self.generated)

    def test_managed_template_supplies_known_styles_without_additions(self):
        self.generate()
        report = normalize_generated_docx(self.generated, MANAGED)
        self.assertEqual(report["addedStyles"], [])
        with zipfile.ZipFile(self.generated) as package, zipfile.ZipFile(MANAGED) as template:
            self.assertEqual(package.read("word/styles.xml"), template.read("word/styles.xml"))
            used = set(re.findall(r'w:(?:pStyle|rStyle) w:val="([^"]+)"', package.read("word/document.xml").decode()))
        self.assertTrue({"5", "Strong", "Emphasis"} <= used, used)
        heading = styled(MANAGED, "heading 5")
        self.assertEqual(heading.find(qn("w:basedOn")).get(qn("w:val")), "4")
        self.assertEqual(heading.find(qn("w:rPr") + "/" + qn("w:sz")).get(qn("w:val")), "24")
        self.assertEqual(heading.find(qn("w:rPr") + "/" + qn("w:u")).get(qn("w:val")), "none")
        self.assertIsNotNone(heading.find(qn("w:rPr") + "/" + qn("w:b")))
        self.assertEqual(validate_docx(self.generated, MANAGED)["template"]["status"], "passed")

    def test_user_template_gets_document_only_derived_and_converter_styles(self):
        template = user_template(self.folder.name, lambda s: without_styles(s, "Strong", "Emphasis", "5", "6"))
        before = template.read_bytes()
        self.generate()
        report = normalize_generated_docx(self.generated, template)
        sources = {item["name"]: item["source"] for item in report["addedStyles"]}
        self.assertEqual(sources, {"heading 5": "derived", "Strong": "converter", "Emphasis": "converter"})
        heading = styled(self.generated, "heading 5")
        self.assertEqual(heading.find(qn("w:pPr") + "/" + qn("w:outlineLvl")).get(qn("w:val")), "4")
        self.assertIsNone(heading.find(qn("w:link")))
        strong = styled(self.generated, "Strong")
        self.assertEqual(strong.find(qn("w:basedOn")).get(qn("w:val")), "a0")
        result = validate_docx(self.generated, template)
        self.assertEqual(result["template"]["status"], "passed", result)
        self.assertEqual(len(result["template"]["addedStyles"]), 3)
        self.assertEqual(template.read_bytes(), before)

    def test_type_collision_is_renamed_not_failed(self):
        collide = lambda s: without_styles(s, "Strong").replace(
            "</w:styles>", '<w:style w:type="paragraph" w:styleId="Strong"><w:name w:val="Strong"/><w:basedOn w:val="a"/></w:style></w:styles>')
        template = user_template(self.folder.name, collide)
        self.generate()
        report = normalize_generated_docx(self.generated, template)
        added = next(item for item in report["addedStyles"] if item.get("renamedFrom") == "Strong")
        self.assertEqual((added["id"], added["name"], added["reason"]), ("Strong2", "Strong 2", "name_in_use"))
        self.assertEqual(validate_docx(self.generated, template)["template"]["status"], "passed")

    def test_code_styles_are_ltr_monospace_and_equivalents_map_to_existing(self):
        document = Document()
        document.add_paragraph("print()", style="Normal")._p.get_or_add_pPr().append(self._style("w:pStyle", "SourceCode"))
        document.add_paragraph("ציטוט")._p.get_or_add_pPr().append(self._style("w:pStyle", "BlockText"))
        document.save(self.generated)
        report = normalize_generated_docx(self.generated, MANAGED)
        self.assertEqual([m["from"] for m in report["mappedStyles"]], ["BlockText"])
        code = styled(self.generated, "SourceCode")
        self.assertEqual(code.find(qn("w:pPr") + "/" + qn("w:bidi")).get(qn("w:val")), "0")
        self.assertEqual(code.find(qn("w:rPr") + "/" + qn("w:rFonts")).get(qn("w:ascii")), "Courier New")
        self.assertEqual(validate_docx(self.generated, MANAGED)["template"]["status"], "passed")

    @staticmethod
    def _style(tag, value):
        node = OxmlElement(tag); node.set(qn("w:val"), value); return node

    def test_header_restored_relationship_renumbered_and_inner_section_removed(self):
        with zipfile.ZipFile(MANAGED) as template:
            header_id = re.search(r'headerReference [^>]*r:id="([^"]+)"', template.read("word/document.xml").decode()).group(1)
        document = Document()
        paragraph = document.add_paragraph("קישור")
        for attempt in range(30):
            if header_id in document.part.rels: break
            document.part.relate_to("https://example.invalid/" + str(attempt), RT.HYPERLINK, is_external=True)
        occupant = document.part.rels[header_id]
        occupant_type, occupant_target = occupant.reltype, occupant.target_ref
        link = OxmlElement("w:hyperlink"); link.set(qn("r:id"), header_id); paragraph._p.append(link)
        document.sections[0].header.paragraphs[0].text = "converter header"
        document.add_paragraph("before break")._p.get_or_add_pPr().append(OxmlElement("w:sectPr"))
        document.add_paragraph("after break")
        document.save(self.generated)
        report = normalize_generated_docx(self.generated, MANAGED)
        codes = {item["code"]: item for item in report["resolutions"]}
        self.assertEqual(codes["relationship_renumbered"]["from"], header_id)
        self.assertEqual(codes["inner_section_removed"]["count"], 1)
        restored = Document(self.generated)
        moved = codes["relationship_renumbered"]["to"]
        self.assertEqual((restored.part.rels[moved].reltype, restored.part.rels[moved].target_ref), (occupant_type, occupant_target))
        self.assertEqual(restored.paragraphs[0]._p.find(qn("w:hyperlink")).get(qn("r:id")), moved)
        with zipfile.ZipFile(self.generated) as package, zipfile.ZipFile(MANAGED) as template:
            for name in (n for n in template.namelist() if re.fullmatch(r"word/header\d+\.xml", n)):
                self.assertEqual(package.read(name), template.read(name))
        self.assertEqual(validate_docx(self.generated, MANAGED)["template"]["status"], "passed")

    def test_directionality_step_that_changes_text_is_skipped_and_reported(self):
        self.generate()
        def corrupt(root):
            next(root.iter(qn("w:t"))).text += "!"
        with patch.object(docx_creation, "directional_runs", corrupt):
            report = normalize_generated_docx(self.generated, MANAGED)
        self.assertIn({"code": "directionality_skipped", "part": "word/document.xml"}, report["resolutions"])
        text = "".join(e.text or "" for e in Document(self.generated).element.iter(qn("w:t")))
        self.assertNotIn("!", text)


if __name__ == "__main__":
    unittest.main()
