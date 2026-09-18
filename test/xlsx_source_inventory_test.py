"""XLSX occurrence identity and dependency regressions; no visual acceptance."""
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from copy import deepcopy
from lxml import etree as XML
from xlsx_source_probe import build_fixture

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from xlsx_source import inventory_xlsx, NS
from xlsx_inventory_contract import valid_xlsx_inventory


class InventoryTests(unittest.TestCase):
    def test_group_with_chart_is_not_misclassified_as_a_supported_chart(self):
        def change(files):
            root = XML.fromstring(files['xl/drawings/drawing1.xml'])
            frame = root.find('.//d:graphicFrame', NS)
            anchor = frame.getparent(); position = anchor.index(frame); anchor.remove(frame)
            group = XML.Element('{' + NS['d'] + '}grpSp')
            group.append(frame)
            XML.SubElement(group, '{' + NS['d'] + '}sp')
            anchor.insert(position, group)
            files['xl/drawings/drawing1.xml'] = XML.tostring(root)
        self.patch(change)
        result = inventory_xlsx(self.source)
        grouped = next(v for v in result['visuals'] if v['charts'])
        self.assertEqual(grouped['kind'], 'unsupported')
        self.assertFalse(grouped['embeddedImageReviewEligible'])
        self.assertTrue(any(g['reason'] == 'unsupported_drawing_object' and g['elementId'] == grouped['elementId'] for g in result['gaps']))
        self.assertTrue(valid_xlsx_inventory(result, result['sourceSha256']))

    def test_raw_image_eligibility_excludes_crop_effects_transforms_and_unknown_markup(self):
        original = self.source.read_bytes()
        baseline = inventory_xlsx(self.source)
        self.assertEqual(sum(v['embeddedImageReviewEligible'] for v in baseline['visuals']), 3)
        changes = [
            lambda p: XML.SubElement(p.find('d:blipFill', NS), '{' + NS['a'] + '}srcRect', l='10000'),
            lambda p: XML.SubElement(p.find('d:blipFill/a:blip', NS), '{' + NS['a'] + '}alphaModFix', amt='50000'),
            lambda p: XML.SubElement(p.find('d:spPr', NS), '{' + NS['a'] + '}xfrm', rot='5400000'),
            lambda p: p.find('d:spPr/a:prstGeom', NS).set('prst', 'ellipse'),
            lambda p: XML.SubElement(p, '{urn:unknown}extension'),
            lambda p: p.find('d:nvPicPr/d:cNvPr', NS).set('hidden', '1'),
            lambda p: p.find('d:blipFill/a:stretch/a:fillRect', NS).set('l', '5000'),
        ]
        for change in changes:
            with self.subTest(change=changes.index(change)):
                self.source.write_bytes(original)
                def mutate(files):
                    root = XML.fromstring(files['xl/drawings/drawing1.xml'])
                    change(root.find('.//d:pic', NS))
                    files['xl/drawings/drawing1.xml'] = XML.tostring(root)
                self.patch(mutate)
                result = inventory_xlsx(self.source)
                self.assertTrue(valid_xlsx_inventory(result, result['sourceSha256']))
                images = [v for v in result['visuals'] if v['kind'] == 'image']
                self.assertEqual([v['embeddedImageReviewEligible'] for v in images], [False, True, True])
                self.assertNotEqual(images[0]['candidateSha256'], next(v for v in baseline['visuals'] if v['kind'] == 'image')['candidateSha256'])

    def test_alternate_images_choose_one_fallback_and_missing_branch_is_a_gap(self):
        mc = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
        def change(files):
            root = XML.fromstring(files['xl/drawings/drawing1.xml'])
            blip = root.find('.//a:blip', NS)
            parent = blip.getparent(); index = parent.index(blip); parent.remove(blip)
            alternate = XML.Element('{' + mc + '}AlternateContent')
            choice = XML.SubElement(alternate, '{' + mc + '}Choice', Requires='future')
            inactive = deepcopy(blip); inactive.set('{' + NS['r'] + '}embed', 'inactive-missing-id'); choice.append(inactive)
            XML.SubElement(alternate, '{' + mc + '}Fallback').append(blip)
            parent.insert(index, alternate)
            files['xl/drawings/drawing1.xml'] = XML.tostring(root)
        self.patch(change)
        result = inventory_xlsx(self.source)
        self.assertEqual(len(result['visuals']), 4)
        self.assertFalse(any(g.get('relationshipId') == 'inactive-missing-id' for g in result['gaps']))
        self.assertEqual(len(result['alternateChoices']), 1)
        def remove(files):
            root = XML.fromstring(files['xl/drawings/drawing1.xml'])
            fallback = root.find('.//{' + mc + '}Fallback'); fallback.getparent().remove(fallback)
            files['xl/drawings/drawing1.xml'] = XML.tostring(root)
        self.patch(remove)
        result = inventory_xlsx(self.source)
        self.assertIn('alternate_content_without_supported_fallback', {g['reason'] for g in result['gaps']})
        self.assertFalse(any(g.get('relationshipId') == 'inactive-missing-id' for g in result['gaps']))

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.source = build_fixture(self.directory.name)

    def patch(self, change):
        with zipfile.ZipFile(self.source) as archive: files = {n: archive.read(n) for n in archive.namelist()}
        change(files)
        with zipfile.ZipFile(self.source, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, data in files.items(): archive.writestr(name, data)

    def test_occurrences_have_source_anchors_and_shared_media_without_shared_decisions(self):
        original = self.source.read_bytes(); result = inventory_xlsx(self.source)
        self.assertTrue(result['scanComplete'])
        self.assertTrue(valid_xlsx_inventory(result, result['sourceSha256']))
        self.assertEqual(len(result['visuals']), 4)
        self.assertEqual(len({v['elementId'] for v in result['visuals']}), 4)
        images = [v for v in result['visuals'] if v['kind'] == 'image']
        self.assertEqual(len({p for v in images for p in v['images']}), 1)
        self.assertCountEqual([v['sourceLocation'] for v in images], ['Evidence!A6', 'Evidence!D6', 'Hidden evidence!C3'])
        self.assertEqual(next(v for v in images if v['sheetIndex'] == 2)['sheetState'], 'hidden')
        chart = next(v for v in result['visuals'] if v['kind'] == 'chart')
        self.assertEqual(chart['sourceLocation'], 'Evidence!H2')
        self.assertIn('xl/worksheets/sheet1.xml', chart['dependencies'])
        self.assertIn('xl/charts/chart1.xml', chart['dependencies'])
        self.assertIn('Observed values', [label['text'] for label in chart['labels']])
        self.assertTrue(all(label['visualParent'] == chart['elementId'] for label in chart['labels']))
        self.assertTrue(all(v['mappingStatus'] == 'unresolved' for v in result['visuals']))
        self.assertEqual(result['externalRelationships'][0]['target'], 'https://invalid.example/never-fetch')
        self.assertEqual(self.source.read_bytes(), original)

    def test_chart_identity_changes_with_values_without_recalculating_formula(self):
        before = next(v for v in inventory_xlsx(self.source)['visuals'] if v['kind'] == 'chart')
        def change(files):
            root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
            root.find('.//s:c[@r="B2"]/s:v', NS).text = '123'
            files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
        self.patch(change)
        after = next(v for v in inventory_xlsx(self.source)['visuals'] if v['kind'] == 'chart')
        self.assertEqual(before['elementId'], after['elementId'])
        self.assertNotEqual(before['candidateSha256'], after['candidateSha256'])
        with zipfile.ZipFile(self.source) as archive:
            root = XML.fromstring(archive.read('xl/worksheets/sheet1.xml'))
            self.assertEqual(root.find('.//s:c[@r="E2"]/s:v', NS).text, '0.5')

    def test_uncertain_anchor_and_external_image_remain_gaps(self):
        def change(files):
            root = XML.fromstring(files['xl/drawings/drawing1.xml'])
            root[0].find('d:from/d:col', NS).text = '-1'
            files['xl/drawings/drawing1.xml'] = XML.tostring(root)
            rels = XML.fromstring(files['xl/drawings/_rels/drawing1.xml.rels'])
            image = next(r for r in rels if r.get('Type').endswith('/image'))
            image.set('TargetMode', 'External'); image.set('Target', 'https://invalid.example/image')
            files['xl/drawings/_rels/drawing1.xml.rels'] = XML.tostring(rels)
        self.patch(change)
        original = self.source.read_bytes(); result = inventory_xlsx(self.source)
        self.assertTrue(valid_xlsx_inventory(result, result['sourceSha256']))
        uncertain = [v for v in result['visuals'] if v['locationStatus'] == 'uncertain']
        self.assertEqual(len(uncertain), 1); self.assertIsNone(uncertain[0]['cell'])
        self.assertEqual(uncertain[0]['sourceLocation'], 'sheet[1]')
        reasons = {g['reason'] for g in result['gaps']}
        self.assertIn('visual_anchor_location_uncertain', reasons)
        self.assertIn('unavailable_visual_relationship', reasons)
        self.assertEqual(self.source.read_bytes(), original)


if __name__ == '__main__': unittest.main()
