"""Verify the synthetic experiment's independent expected occurrence inventory."""
import tempfile
import unittest
import zipfile
from pathlib import Path
from lxml import etree as XML
from docx.oxml.ns import qn
from docx_source_probe import build_fixture


class FixtureTests(unittest.TestCase):
    def test_shared_image_does_not_collapse_distinct_occurrences(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(Path(directory))
            with zipfile.ZipFile(source) as package:
                root = XML.fromstring(package.read("word/document.xml"))
                paragraphs = root.find(qn("w:body")).findall(qn("w:p"))
                first = next(paragraphs[2].iter(qn("a:blip")))
                repeated = next(paragraphs[6].iter(qn("a:blip")))
                self.assertEqual(first.get(qn("r:embed")), repeated.get(qn("r:embed")))
                self.assertEqual(len(list(root.iter(qn("a:blip")))), 4)
                self.assertEqual(len([n for n in package.namelist() if n.startswith("word/media/")]), 3)
                self.assertEqual(len(list(paragraphs[3].iter(qn("wp:anchor")))), 1)
                self.assertIn(b"VML GROUP EVIDENCE", XML.tostring(paragraphs[7]))
                self.assertIn(b"HEADER EVIDENCE", package.read("word/header1.xml"))
                self.assertIn(b"FOOTER EVIDENCE", package.read("word/footer1.xml"))


if __name__ == "__main__": unittest.main()
