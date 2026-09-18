"""Frozen Calc input contract; synthetic workbooks only, no provider calls."""
import io
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path
from lxml import etree as XML

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from office_renderer import prepare_spreadsheet_copy, SpreadsheetRenderer
from xlsx_source_probe import build_fixture

MAIN = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def fail(code): raise ValueError(code)


class FrozenInputTests(unittest.TestCase):
    def test_calc_selects_the_same_nested_fallbacks_as_visual_inventory(self):
        from copy import deepcopy
        from xlsx_source import inventory_xlsx, NS
        mc = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'
        def alternate(files):
            root = XML.fromstring(files['xl/drawings/drawing1.xml'])
            blip = root.find('.//a:blip', NS); parent = blip.getparent()
            index = parent.index(blip); parent.remove(blip)
            outer = XML.Element(mc + 'AlternateContent')
            choice = XML.SubElement(outer, mc + 'Choice', Requires='a')
            other = deepcopy(blip); other.set('{' + NS['r'] + '}embed', 'unselected-relationship')
            choice.append(other)
            # An unsupported nested branch inside Choice must not be visited.
            XML.SubElement(choice, mc + 'AlternateContent')
            fallback = XML.SubElement(outer, mc + 'Fallback')
            inner = XML.SubElement(fallback, mc + 'AlternateContent')
            XML.SubElement(inner, mc + 'Choice', Requires='a').append(deepcopy(other))
            XML.SubElement(inner, mc + 'Fallback').append(blip)
            parent.insert(index, outer)
            files['xl/drawings/drawing1.xml'] = XML.tostring(root)
        data = self.changed(alternate); self.source.write_bytes(data)
        inventory = inventory_xlsx(self.source)
        prepared, policy = prepare_spreadsheet_copy(data, fail)
        self.assertEqual(policy['alternateChoices'], inventory['alternateChoices'])
        self.assertEqual(len(policy['alternateChoices']), 2)
        with zipfile.ZipFile(io.BytesIO(prepared)) as archive:
            drawing = archive.read('xl/drawings/drawing1.xml')
            self.assertNotIn(b'AlternateContent', drawing)
            self.assertNotIn(b'unselected-relationship', drawing)
            self.assertEqual(len(XML.fromstring(drawing).findall('.//a:blip', NS)), 2)
        self.assertEqual(self.source.read_bytes(), data)

    def test_missing_or_ambiguous_fallback_refuses_calc_preparation(self):
        mc = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'
        for count in (0, 2):
            def change(files):
                root = XML.fromstring(files['xl/drawings/drawing1.xml'])
                node = XML.SubElement(root, mc + 'AlternateContent')
                XML.SubElement(node, mc + 'Choice', Requires='a')
                for _ in range(count): XML.SubElement(node, mc + 'Fallback')
                files['xl/drawings/drawing1.xml'] = XML.tostring(root)
            with self.subTest(fallbacks=count), self.assertRaisesRegex(ValueError, 'calc_unsupported_alternate_content'):
                prepare_spreadsheet_copy(self.changed(change), fail)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.source = build_fixture(self.temp.name)
        self.original = self.source.read_bytes()

    def changed(self, change):
        with zipfile.ZipFile(io.BytesIO(self.original)) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        change(files)
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w') as archive:
            for name, content in files.items(): archive.writestr(name, content)
        return output.getvalue()

    def test_preparation_freezes_saved_value_and_preserves_styles_media_and_original(self):
        def stale(files):
            root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
            root.find('.//' + MAIN + 'c[@r="E2"]/' + MAIN + 'v').text = '0.875'
            files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
        data = self.changed(stale)
        prepared, policy = prepare_spreadsheet_copy(data, fail)
        with zipfile.ZipFile(io.BytesIO(prepared)) as archive, zipfile.ZipFile(io.BytesIO(data)) as original:
            root = XML.fromstring(archive.read('xl/worksheets/sheet1.xml'))
            self.assertEqual(len(root.findall('.//' + MAIN + 'f')), 0)
            self.assertEqual(root.find('.//' + MAIN + 'c[@r="E2"]/' + MAIN + 'v').text, '0.875')
            for part in original.namelist():
                if part.startswith('xl/media/'):
                    self.assertEqual(archive.read(part), original.read(part))
            self.assertEqual(XML.tostring(XML.fromstring(archive.read('xl/styles.xml'))),
                             XML.tostring(XML.fromstring(original.read('xl/styles.xml'))))
            workbook = XML.fromstring(archive.read('xl/workbook.xml'))
            self.assertTrue(all(s.get('state', 'visible') == 'visible' for s in workbook.findall(MAIN + 'sheets/' + MAIN + 'sheet')))
            for part in archive.namelist():
                if part.endswith('.rels'):
                    self.assertFalse(any(r.get('TargetMode') == 'External' for r in XML.fromstring(archive.read(part))))
        self.assertEqual(policy['frozenFormulas'][0]['storedValue'], '0.875')
        self.assertEqual(len(policy['removedLinks']), 1)
        self.assertEqual(policy['shownSheets'][0]['sheetName'], 'Hidden evidence')
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_missing_result_active_content_and_nonpassive_links_fail_before_office(self):
        with patch('office_renderer.find_soffice', return_value=None):
            with self.assertRaisesRegex(ValueError, 'office_renderer_missing'):
                SpreadsheetRenderer(Path(self.temp.name), fail)
        self.assertEqual(self.source.read_bytes(), self.original)
        def no_cache(files):
            root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
            cell = root.find('.//' + MAIN + 'c[@r="E2"]')
            cell.remove(cell.find(MAIN + 'v'))
            files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
        def active(files): files['xl/vbaProject.bin'] = b'not executed'
        def external_image(files):
            root = XML.fromstring(files['xl/drawings/_rels/drawing1.xml.rels'])
            root[0].set('Target', 'https://invalid.example/no-fetch'); root[0].set('TargetMode', 'External')
            files['xl/drawings/_rels/drawing1.xml.rels'] = XML.tostring(root)
        def conditional_formula(files):
            root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
            formatting = XML.SubElement(root, MAIN + 'conditionalFormatting', sqref='A1')
            rule = XML.SubElement(formatting, MAIN + 'cfRule', type='expression', priority='1')
            XML.SubElement(rule, MAIN + 'formula').text = '1+1'
            files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
        def chart_expression(files):
            root = XML.fromstring(files['xl/charts/chart1.xml'])
            root.find('.//{http://schemas.openxmlformats.org/drawingml/2006/chart}f').text = 'SUM(Evidence!B2:B3)'
            files['xl/charts/chart1.xml'] = XML.tostring(root)
        for mutation, error in [(no_cache, 'calc_missing_stored_formula_result'), (active, 'calc_active_content'),
                                (external_image, 'calc_external_reference'), (conditional_formula, 'calc_unsupported_formula_context'),
                                (chart_expression, 'calc_unsupported_chart_reference')]:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                prepare_spreadsheet_copy(self.changed(mutation), fail)

    def test_string_result_stays_literal_instead_of_becoming_a_formula(self):
        def cached_string(files):
            root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
            cell = root.find('.//' + MAIN + 'c[@r="E2"]'); cell.set('t', 'str')
            cell.find(MAIN + 'v').text = '=1+999'
            files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
        prepared, _ = prepare_spreadsheet_copy(self.changed(cached_string), fail)
        with zipfile.ZipFile(io.BytesIO(prepared)) as archive:
            root = XML.fromstring(archive.read('xl/worksheets/sheet1.xml'))
            cell = root.find('.//' + MAIN + 'c[@r="E2"]')
            self.assertEqual(cell.get('t'), 'inlineStr')
            self.assertEqual(cell.find(MAIN + 'is/' + MAIN + 't').text, '=1+999')
            self.assertIsNone(cell.find(MAIN + 'f'))


if __name__ == '__main__': unittest.main()
