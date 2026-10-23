"""Regression fixtures for mixed available, missing and externally linked media."""
import hashlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

from PIL import Image
from pptx import Presentation
from pptx.util import Inches

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from office_renderer import prepare_presentation_copy, presentation_info, check_package
from pptx_source import extract_pptx

REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'


def fixture(path, slides=48):
    deck = Presentation()
    poster = io.BytesIO()
    Image.new('RGB', (160, 90), '#156080').save(poster, 'PNG')
    for index in range(slides):
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        slide.shapes.add_textbox(Inches(.5), Inches(.2), Inches(8), Inches(.6)).text = 'Slide ' + str(index + 1)
        if index == 0:
            for number in range(3):
                slide.shapes.add_movie(io.BytesIO(b'fixture-video-' + bytes([number])), Inches(.4 + number * 3),
                    Inches(1.5), Inches(2.8), Inches(1.8), poster_frame_image=io.BytesIO(poster.getvalue()), mime_type='video/mp4')
    deck.save(path)
    with zipfile.ZipFile(path) as z:
        parts = {name: z.read(name) for name in z.namelist()}
    relpart = 'ppt/slides/_rels/slide1.xml.rels'
    rels = ET.fromstring(parts[relpart])
    for rel in rels:
        if rel.get('Type', '').endswith(('/video', '/media')):
            if rel.get('Target') == '../media/media1.mp4':
                parts.pop('ppt/media/media1.mp4', None)  # Missing internal video.
            elif rel.get('Target') == '../media/media2.mp4':
                rel.set('Target', 'file:///C:/author/airport.avi')
                rel.set('TargetMode', 'External')
                parts.pop('ppt/media/media2.mp4', None)
    parts[relpart] = ET.tostring(rels)
    with zipfile.ZipFile(path, 'w') as z:
        for name, data in parts.items(): z.writestr(name, data)
    return parts


def fail(code):
    raise ValueError(code)


class PresentationMediaTests(unittest.TestCase):
    def test_static_copy_retains_all_slides_posters_and_original(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder) / 'original.pptx', Path(folder) / 'static.pptx'
            parts = fixture(source)
            original = source.read_bytes()
            coverage = prepare_presentation_copy(source, target, fail)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(presentation_info(target, fail)[0], 48)
            self.assertEqual(coverage['scope'], 'static-slides-only')
            self.assertEqual(len(coverage['excludedMedia']), 6)
            self.assertEqual({(m['referenceKind'], m['assetPresent']) for m in coverage['excludedMedia']},
                             {('internal', False), ('external', False), ('internal', True)})
            self.assertEqual(coverage['renderInputSha256'], hashlib.sha256(target.read_bytes()).hexdigest())
            with zipfile.ZipFile(target) as z:
                check_package(z, fail)
                for name, data in parts.items():
                    if name not in ('ppt/slides/slide1.xml', 'ppt/slides/_rels/slide1.xml.rels'):
                        self.assertEqual(z.read(name), data, name)
                slide = z.read('ppt/slides/slide1.xml')
                self.assertNotIn(b'videoFile', slide)
                self.assertNotIn(b'ppaction://media', slide)
                self.assertNotIn(b'timing', slide)
                self.assertIn(b'blip', slide)

    def test_missing_internal_video_does_not_block_text_or_clear_media_gap(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / 'original.pptx'
            fixture(source)
            original = source.read_bytes()
            text, mapping, _ = extract_pptx(source)
            self.assertIn('Slide 48', text)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(mapping['slideCount'], 48)
            self.assertTrue(mapping['extractionWarnings'])
            self.assertEqual(len(mapping['mediaCoverage']['excludedMedia']), 6)
            self.assertTrue(all(m['coverage'] == 'not-reviewed' for m in mapping['mediaCoverage']['excludedMedia']))
            self.assertTrue(any('/relationship[' in e['sourceLocation'] for e in mapping['entries']))

    def test_other_external_links_active_content_and_ambiguous_media_still_fail(self):
        for kind, expected in [('image', 'office_external_reference'), ('externalLink', 'office_external_reference'),
                               ('oleObject', 'office_external_reference'), ('unknown-media-use', 'office_unsupported_media_reference'),
                               ('active', 'office_active_content')]:
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as folder:
                source, target = Path(folder) / 'original.pptx', Path(folder) / 'static.pptx'
                parts = fixture(source, 1)
                if kind == 'active':
                    parts['ppt/activeX/activeX1.bin'] = b'active'
                elif kind == 'unknown-media-use':
                    tree = ET.fromstring(parts['ppt/slides/slide1.xml'])
                    rels = ET.fromstring(parts['ppt/slides/_rels/slide1.xml.rels'])
                    video = next(r for r in rels if r.get('Type', '').endswith('/video'))
                    ET.SubElement(tree, 'unknown', {'{' + R + '}id': video.get('Id')})
                    parts['ppt/slides/slide1.xml'] = ET.tostring(tree)
                else:
                    rels = ET.fromstring(parts['ppt/slides/_rels/slide1.xml.rels'])
                    ET.SubElement(rels, '{' + REL + '}Relationship', {'Id': 'blocked', 'Type': R + '/' + kind,
                        'Target': 'https://example.invalid/unavailable', 'TargetMode': 'External'})
                    parts['ppt/slides/_rels/slide1.xml.rels'] = ET.tostring(rels)
                with zipfile.ZipFile(source, 'w') as z:
                    for name, data in parts.items(): z.writestr(name, data)
                with self.assertRaisesRegex(ValueError, expected): prepare_presentation_copy(source, target, fail)

    def test_passive_hyperlinks_are_removed_only_from_static_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder) / 'original.pptx', Path(folder) / 'static.pptx'
            deck = Presentation()
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            run = slide.shapes.add_textbox(0, 0, Inches(4), Inches(1)).text_frame.paragraphs[0].add_run()
            run.text = 'Visible link label'
            run.hyperlink.address = 'https://example.invalid/never-fetch'
            deck.save(source)
            original = source.read_bytes()
            coverage = prepare_presentation_copy(source, target, fail)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(len(coverage['disabledHyperlinks']), 1)
            self.assertEqual(coverage['excludedMedia'], [])
            with zipfile.ZipFile(target) as z:
                check_package(z, fail)
                self.assertIn(b'Visible link label', z.read('ppt/slides/slide1.xml'))
                self.assertNotIn(b'hlinkClick', z.read('ppt/slides/slide1.xml'))

    def test_embedded_objects_use_only_cached_preview_and_preserve_geometry(self):
        for with_preview in (True, False):
            with self.subTest(preview=with_preview), tempfile.TemporaryDirectory() as folder:
                source, target = Path(folder) / 'original.pptx', Path(folder) / 'static.pptx'
                deck = Presentation()
                slide = deck.slides.add_slide(deck.slide_layouts[6])
                poster = io.BytesIO()
                Image.new('RGB', (160, 90), 'red').save(poster, 'PNG')
                shape = slide.shapes.add_ole_object(io.BytesIO(b'never execute'), 'Equation.3',
                    Inches(1), Inches(2), Inches(3), Inches(1), icon_file=io.BytesIO(poster.getvalue()))
                if not with_preview:
                    pic = shape._element.find('.//{http://schemas.openxmlformats.org/presentationml/2006/main}pic')
                    pic.getparent().remove(pic)
                deck.save(source)
                original = source.read_bytes()
                if not with_preview:
                    with self.assertRaisesRegex(ValueError, 'office_object_preview_missing'):
                        prepare_presentation_copy(source, target, fail)
                    continue
                coverage = prepare_presentation_copy(source, target, fail)
                self.assertEqual(source.read_bytes(), original)
                self.assertEqual(coverage['embeddedObjects'][0]['coverage'], 'cached-preview-only')
                with zipfile.ZipFile(target) as z:
                    check_package(z, fail)
                    self.assertFalse(any('/embeddings/' in n for n in z.namelist()))
                    self.assertNotIn(b'oleObj', z.read('ppt/slides/slide1.xml'))
                picture = Presentation(target).slides[0].shapes[0]
                self.assertEqual((picture.left, picture.top, picture.width, picture.height),
                                 (Inches(1), Inches(2), Inches(3), Inches(1)))

    def test_compatibility_prefixes_used_only_in_attribute_values_survive(self):
        from lxml import etree as XML
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder) / 'original.pptx', Path(folder) / 'static.pptx'
            parts = fixture(source, 1)
            original = XML.fromstring(parts['ppt/slides/slide1.xml'])
            mc = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
            tree = XML.Element(original.tag, nsmap={**original.nsmap, 'mc': mc, 'p14': 'http://schemas.microsoft.com/office/powerpoint/2010/main'})
            tree.set('{' + mc + '}Ignorable', 'p14')
            tree.extend(original)
            parts['ppt/slides/slide1.xml'] = XML.tostring(tree)
            with zipfile.ZipFile(source, 'w') as z:
                for name, data in parts.items(): z.writestr(name, data)
            prepare_presentation_copy(source, target, fail)
            with zipfile.ZipFile(target) as z:
                tree = XML.fromstring(z.read('ppt/slides/slide1.xml'))
                self.assertIn('p14', tree.nsmap)
                self.assertEqual(tree.get('{' + mc + '}Ignorable'), 'p14')


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--fixture':
        fixture(Path(sys.argv[2]))
    else:
        unittest.main()
