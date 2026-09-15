import io
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

from PIL import Image
from pptx import Presentation
from pptx.util import Inches
from pptx.oxml.xmlchemy import OxmlElement

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from pptx_source import extract_pptx


class PptxSourceTests(unittest.TestCase):
    def test_grouped_text_hidden_slide_notes_and_asset_occurrences(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder)/'source.pptx'
            ppt = Presentation()
            slide = ppt.slides.add_slide(ppt.slide_layouts[6])
            group = slide.shapes.add_group_shape()
            group.shapes.add_textbox(0, 0, Inches(4), Inches(1)).text = 'Grouped Hebrew: שלום'
            slide.notes_slide.notes_text_frame.text = 'Speaker notes unique'
            output = io.BytesIO()
            Image.new('RGB', (30, 20), 'red').save(output, 'PNG')
            for index in range(2):
                slide.shapes.add_picture(io.BytesIO(output.getvalue()), Inches(index), Inches(2))
            hidden = ppt.slides.add_slide(ppt.slide_layouts[6])
            hidden._element.set('show', '0')
            hidden.shapes.add_textbox(0, 0, Inches(2), Inches(1)).text = 'Hidden text'
            unknown = OxmlElement('p:extLst')
            hidden._element.append(unknown)
            ppt.save(source)
            original = source.read_bytes()
            text, mapping, files = extract_pptx(source)
            self.assertEqual(source.read_bytes(), original)
            self.assertIn('Grouped Hebrew: שלום', text)
            self.assertIn('Speaker notes unique', text)
            self.assertIn('# Slide 2 [hidden]', text)
            self.assertIn('Hidden text', text)
            self.assertNotIn('Click to edit', text)
            self.assertEqual(mapping['slideCount'], 2)
            self.assertEqual(len(files), 1)
            pictures = [a for a in mapping['visualAssets'] if a['mimeType'] == 'image/png']
            self.assertEqual(len(pictures), 1)
            self.assertEqual(len(pictures[0]['occurrences']), 2)
            self.assertNotEqual(pictures[0]['occurrences'][0]['elementId'], pictures[0]['occurrences'][1]['elementId'])
            candidates = [a for a in mapping['visualAssets'] if a.get('renderOnly')]
            self.assertTrue(candidates)
            self.assertTrue(all('path' not in a for a in candidates))
            self.assertTrue(all(e['parsedTextLineEnd'] <= len(text.splitlines()) for e in mapping['entries']))

    def test_unsafe_xml_and_broken_packages_fail_without_modifying_input(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder)/'bad.pptx'
            with zipfile.ZipFile(source, 'w') as archive:
                archive.writestr('ppt/presentation.xml', '<!DOCTYPE x [<!ENTITY y "bad">]><x/>')
            original = source.read_bytes()
            with self.assertRaises(ValueError):
                extract_pptx(source)
            self.assertEqual(source.read_bytes(), original)

    def test_office_preflight_rejects_external_active_and_utf16_entities(self):
        from office_renderer import presentation_info
        def fail(code):
            raise ValueError(code)
        for name, payload, code in (
            ('ppt/slides/_rels/slide1.xml.rels', b'<Relationships><Relationship TargetMode="External" Target="https://example.invalid/asset"/></Relationships>', 'office_external_reference'),
            ('ppt/slides/slide1.xml', '<!DOCTYPE x [<!ENTITY remote SYSTEM "https://example.invalid/">]><x/>'.encode('utf-16'), 'office_active_content'),
            ('ppt/embeddings/oleObject1.bin', b'active', 'office_active_content'),
        ):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                source = Path(directory)/'unsafe.pptx'
                with zipfile.ZipFile(source, 'w') as archive:
                    archive.writestr(name, payload)
                with self.assertRaisesRegex(ValueError, code):
                    presentation_info(source, fail)


class CandidateVolumeTests(unittest.TestCase):
    def test_plain_tables_and_connectors_are_bounded_and_transition_ignored(self):
        from pptx.enum.shapes import MSO_CONNECTOR
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder)/'source.pptx'
            deck = Presentation()
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            for n in range(20):
                slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, 0, n*100, 10000, n*100)
            table = slide.shapes.add_table(2, 2, 0, 0, Inches(2), Inches(1)).table
            table.cell(0, 0).text = 'Canonical value 42'
            # A genuinely unstyled, unmerged table needs no separate candidate.
            for child in list(table._tbl.tblPr):
                table._tbl.tblPr.remove(child)
            slide._element.append(OxmlElement('p:transition'))
            deck.save(source)
            text, mapping, _ = extract_pptx(source)
            self.assertIn('Canonical value 42', text)
            items = [i for a in mapping['visualAssets'] for i in a['occurrences']]
            layouts = [i for i in items if i['elementId'] == 'slide[1]/layout']
            self.assertEqual(len(layouts), 1)
            self.assertFalse(any('/dynamic[' in i['elementId'] for i in items))
            self.assertLess(len(items), 5)

    def test_smartart_text_is_canonical_and_visual_relationships_stay_pending(self):
        import xml.etree.ElementTree as ET
        from pptx_source import NS
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder)/'source.pptx'
            deck = Presentation()
            deck.slides.add_slide(deck.slide_layouts[6])
            deck.save(source)
            with zipfile.ZipFile(source) as z:
                parts = {name: z.read(name) for name in z.namelist()}
            slide = ET.fromstring(parts['ppt/slides/slide1.xml'])
            frame = ET.SubElement(slide.find('p:cSld/p:spTree', NS), '{'+NS['p']+'}graphicFrame')
            diagram_ns = 'http://schemas.openxmlformats.org/drawingml/2006/diagram'
            ET.SubElement(frame, '{'+diagram_ns+'}relIds', {'{'+NS['r']+'}dm': 'rIdDiagram'})
            parts['ppt/slides/slide1.xml'] = ET.tostring(slide)
            relpart = 'ppt/slides/_rels/slide1.xml.rels'
            rels = ET.fromstring(parts[relpart])
            ET.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                {'Id': 'rIdDiagram', 'Type': NS['r']+'/diagramData', 'Target': '../diagrams/data1.xml'})
            parts[relpart] = ET.tostring(rels)
            parts['ppt/diagrams/data1.xml'] = ('<d:dataModel xmlns:d="'+diagram_ns+'" xmlns:a="'+NS['a']+'"><a:t>SmartArt value 73</a:t></d:dataModel>').encode()
            with zipfile.ZipFile(source, 'w') as z:
                for name, data in parts.items(): z.writestr(name, data)
            text, mapping, _ = extract_pptx(source)
            self.assertIn('SmartArt value 73', text)
            self.assertTrue(any(e['kind'] == 'smartart-text' and 'data1.xml' in e['sourceLocation'] for e in mapping['entries']))
            self.assertTrue(mapping['visualAssets'])


class ThemeRepairTests(unittest.TestCase):
    def test_repair_is_scoped_idempotent_and_preserves_original(self):
        from office_renderer import prepare_theme_copy
        import xml.etree.ElementTree as ET
        ns = 'http://schemas.openxmlformats.org/drawingml/2006/main'
        for latin, explicit, expected in [('Calibri', '', 'Calibri'), ('Calibri Light', '', 'Calibri Light'),
                                         ('Verdana', '', ''), ('Calibri', 'Arial', 'Arial')]:
            with self.subTest(latin=latin, explicit=explicit), tempfile.TemporaryDirectory() as folder:
                source, target, again = [Path(folder)/name for name in ('source.pptx', 'target.pptx', 'again.pptx')]
                xml = f'<a:theme xmlns:a="{ns}"><a:minorFont><a:latin typeface="{latin}"/><a:cs typeface="{explicit}"/><a:font script="Hebr" typeface="Arial"/></a:minorFont></a:theme>'
                with zipfile.ZipFile(source, 'w') as z:
                    z.writestr('ppt/theme/theme1.xml', xml)
                    z.writestr('ppt/slides/slide1.xml', b'<original/>')
                original = source.read_bytes()
                policy = {'fonts': {'Calibri': 'hash', 'Calibri Light': 'hash'}}
                prepare_theme_copy(source, target, policy)
                prepare_theme_copy(target, again, policy)
                self.assertEqual(original, source.read_bytes())
                with zipfile.ZipFile(target) as z, zipfile.ZipFile(again) as z2:
                    self.assertEqual(z.read('ppt/slides/slide1.xml'), b'<original/>')
                    self.assertEqual(z.read('ppt/theme/theme1.xml'), z2.read('ppt/theme/theme1.xml'))
                    self.assertEqual(ET.fromstring(z.read('ppt/theme/theme1.xml')).find('.//{' + ns + '}cs').get('typeface'), expected)
                prepare_theme_copy(source, again, {'fonts': {}})
                with zipfile.ZipFile(again) as z:
                    self.assertEqual(z.read('ppt/theme/theme1.xml').decode(), xml)

    def test_limited_pptx_requires_current_resolved_coverage(self):
        from visual_source_contract import visual_coverage_complete
        coverage = dict(sourceSha256='a'*64, canonicalTextSha256='b'*64, locationMapSha256='c'*64,
                        occurrenceCount=1, resolvedCount=1, pendingCount=0, unresolvedCount=0)
        record = dict(format='pptx', sourceSha256='a'*64, lastProcessed=dict(canonicalTextSha256='b'*64,
                      locationMapSha256='c'*64, visualCoverage=coverage))
        self.assertTrue(visual_coverage_complete(record))
        for change in [dict(unresolvedCount=1), dict(pendingCount=1), dict(sourceSha256='d'*64), dict(locationMapSha256='d'*64)]:
            current = dict(coverage)
            coverage.update(change)
            self.assertFalse(visual_coverage_complete(record))
            coverage.clear()
            coverage.update(current)


if __name__ == '__main__':
    unittest.main()
