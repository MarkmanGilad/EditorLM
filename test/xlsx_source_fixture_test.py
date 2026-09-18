"""Independent OOXML expectations for the visual spreadsheet source fixture."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from lxml import etree as XML
from xlsx_source_probe import build_fixture, MAIN

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))


class FixtureTests(unittest.TestCase):
    def test_visual_extraction_retains_cells_and_occurrence_markers_without_approval(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory); original = source.read_bytes()
            spec = importlib.util.spec_from_file_location('xlsx_visual_extractor', TOOLS / 'extract-source.py')
            extractor = importlib.util.module_from_spec(spec); spec.loader.exec_module(extractor)
            metadata, assets = {}, {}
            text, entries = extractor.extract_xlsx(source, metadata, assets)
            self.assertEqual(metadata['schemaVersion'], 7)
            self.assertEqual(len(metadata['xlsxInventory']['visuals']), 4)
            self.assertEqual(len(assets), 1)
            pictures = [a for a in metadata['visualAssets'] if not a.get('renderOnly')]
            self.assertEqual(len(pictures), 1)
            self.assertEqual(len(pictures[0]['occurrences']), 3)
            self.assertEqual(text.count('[image:'), 3)
            self.assertEqual(text.count('[visual:'), 1)
            self.assertIn('Observed values', text)
            self.assertIn('HIDDEN EVIDENCE', text)
            self.assertIn('Formula expression: =D2*2 [cached result not extracted]', text)
            markers = [e for e in entries if e['kind'] == 'visual-marker']
            self.assertEqual(len({e['elementId'] for e in markers}), 4)
            self.assertTrue(all(e['unitKind'] == 'xlsx-element' for e in markers))
            labels = [e for e in entries if e['kind'] == 'stored-visual-label']
            self.assertTrue(labels)
            self.assertTrue(all(e['sourcePart'] == 'xl/charts/chart1.xml' and e['visualParent'] in {m['elementId'] for m in markers} for e in labels))
            self.assertTrue(all('review' not in item for a in metadata['visualAssets'] for item in a['occurrences']))
            self.assertEqual(source.read_bytes(), original)

    def test_controlled_workbook_contains_distinct_occurrences_and_stored_values(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory); original = source.read_bytes()
            with zipfile.ZipFile(source) as archive:
                names = archive.namelist()
                ns = {'s': MAIN, 'd': 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'}
                workbook = XML.fromstring(archive.read('xl/workbook.xml'))
                self.assertEqual([(s.get('name'), s.get('state')) for s in workbook.findall('s:sheets/s:sheet', ns)],
                                 [('Evidence', 'visible'), ('Hidden evidence', 'hidden')])
                sheet = XML.fromstring(archive.read('xl/worksheets/sheet1.xml'))
                self.assertEqual(sheet.find('.//s:c[@r="D2"]/s:v', ns).text, '0.25')
                self.assertEqual(sheet.find('.//s:c[@r="E2"]/s:f', ns).text, 'D2*2')
                self.assertEqual(sheet.find('.//s:c[@r="E2"]/s:v', ns).text, '0.5')
                self.assertIn(b'numFmtId="9"', archive.read('xl/styles.xml'))  # Built-in 0%.
                drawings = [XML.fromstring(archive.read(n)) for n in names
                            if n.startswith('xl/drawings/drawing') and n.endswith('.xml')]
                self.assertEqual(sum(len(d.findall('.//d:pic', ns)) for d in drawings), 3)
                self.assertEqual(sum(len(d.findall('.//d:graphicFrame', ns)) for d in drawings), 1)
                anchors = [(a.find('d:from/d:col', ns).text, a.find('d:from/d:row', ns).text)
                           for d in drawings for a in d]
                self.assertCountEqual(anchors, [('0', '5'), ('3', '5'), ('2', '2'), ('7', '1')])
                self.assertEqual(len([n for n in names if n.startswith('xl/media/')]), 1)
                self.assertTrue(any(n.startswith('xl/comments/') for n in names))
                self.assertTrue(any(b'https://invalid.example/never-fetch' in archive.read(n)
                                    for n in names if n.endswith('.rels')))
            spec = importlib.util.spec_from_file_location('xlsx_fixture_extractor', TOOLS / 'extract-source.py')
            extractor = importlib.util.module_from_spec(spec); spec.loader.exec_module(extractor)
            text, locations = extractor.extract_xlsx(source)
            self.assertIn('HIDDEN EVIDENCE', text)
            self.assertIn('Formula expression: =D2*2 [cached result not extracted]', text)
            self.assertTrue(any(e['sourceLocation'] == 'Evidence!D2' for e in locations))
            self.assertNotIn('[image:', text)
            self.assertNotIn('[visual:', text)
            self.assertEqual(source.read_bytes(), original)


if __name__ == '__main__': unittest.main()
