"""Structural scan regression fixtures: occurrences, not distinct resources."""
import tempfile
import unittest
from pathlib import Path
from pypdf import PdfWriter
from pypdf.generic import NameObject, BooleanObject, NumberObject, DictionaryObject, DecodedStreamObject
from pdf_targeted_review_test import fixture
from pdf_source import inventory_pdf, _scan_evidence


def multilayer_fixture(directory, count=1, flag=True, extra=False, form=False, inline=False):
    mask = b'q 100 0 0 100 40 50 cm /M Do Q '
    if inline:
        mask = b'q 100 0 0 100 40 50 cm BI /W 1 /H 1 /BPC 1 /IM true ID \x80 EI Q '
    source = fixture(directory, b'q 560 0 0 730 20 30 cm /I Do Q ' + mask + mask
                     + (b'q 20 0 0 20 80 90 cm /I Do Q' if extra else b'')
                     + b' BT /F1 12 Tf 40 100 Td (Selectable overlay) Tj ET', form=form)
    writer = PdfWriter(clone_from=source)
    resources = writer.pages[0]['/Resources']
    if form:
        resources = resources['/XObject']['/F']['/Resources']
    stencil = DecodedStreamObject(); stencil.set_data(b'\x80')
    stencil.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
                    NameObject('/Width'): NumberObject(1), NameObject('/Height'): NumberObject(1),
                    NameObject('/BitsPerComponent'): NumberObject(1),
                    NameObject('/ImageMask'): BooleanObject(flag) if isinstance(flag, bool) else NumberObject(flag)})
    resources['/XObject'][NameObject('/M')] = writer._add_object(stencil)
    for _ in range(count - 1): writer.add_page(writer.pages[0])
    writer.write(source); writer.close()
    return source


class MultilayerScanTests(unittest.TestCase):
    def test_reflected_scan_and_zero_area_occurrence_keep_visible_inventory_consistent(self):
        with tempfile.TemporaryDirectory() as root:
            source = fixture(root, b'q -560 0 0 730 580 30 cm /I Do Q q 0 0 0 10 30 40 cm /I Do Q')
            inventory = inventory_pdf(source)
            self.assertTrue(inventory['pages'][0]['scanPage'])
            self.assertEqual(inventory['pages'][0]['imageCount'], 1)
            self.assertEqual(inventory['images'][1]['regionStatus'], 'outside_crop')

    def test_multilayer_111_pages_and_form_inline_overlays(self):
        for count, form, inline in ((111, False, False), (1, True, False), (1, False, True)):
            with self.subTest(count=count, form=form, inline=inline), tempfile.TemporaryDirectory() as root:
                value = inventory_pdf(multilayer_fixture(root, count=count, form=form, inline=inline))
                self.assertEqual(value['inventoryVersion'], 4)
                for page in value['pages']:
                    self.assertTrue(page['scanPage'])
                    self.assertFalse(page['appearanceRequired'])
                    self.assertEqual(page['imageCount'], 3)
                    proof = page['scanEvidence']
                    self.assertEqual(len(set([proof['baseElementId'], *proof['maskElementIds']])), 3)
                self.assertTrue(all(image['role'] == 'page_scan' for image in value['images']))

    def test_false_or_malformed_mask_and_additional_photo_are_not_scans(self):
        for flag, extra in ((False, False), (1, False), (True, True)):
            with self.subTest(flag=flag, extra=extra), tempfile.TemporaryDirectory() as root:
                value = inventory_pdf(multilayer_fixture(root, flag=flag, extra=extra))
                self.assertFalse(value['pages'][0]['scanPage'])
                self.assertTrue(value['pages'][0]['appearanceRequired'])

    def test_mask_polygon_not_just_bounding_box_must_be_contained(self):
        base = dict(elementId='base', imageMaskStatus='absent', regionStatus='known',
                    pageCoverage=dict(area=.96, width=1, height=1),
                    visiblePolygon=[(0, 1), (1, 0), (100, 0), (100, 100), (0, 100)])
        mask = dict(elementId='mask', imageMaskStatus='true', regionStatus='known',
                    visiblePolygon=[(0, 0), (.5, 0), (.5, .5), (0, .5)])
        self.assertIsNone(_scan_evidence([base, mask]))
        mask['visiblePolygon'] = [(2, 2), (3, 2), (3, 3), (2, 3)]
        self.assertEqual(_scan_evidence([base, mask])['maskElementIds'], ['mask'])
        self.assertIsNone(_scan_evidence([mask]))

    def test_smask_and_mask_do_not_make_a_second_raster_a_stencil(self):
        for name in ('/SMask', '/Mask'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as root:
                source = multilayer_fixture(root, flag=False)
                writer = PdfWriter(clone_from=source)
                images = writer.pages[0]['/Resources']['/XObject']
                images['/M'][NameObject(name)] = images.raw_get('/I')
                writer.write(source); writer.close()
                result = inventory_pdf(source)
                self.assertTrue(result['pages'][0]['appearanceRequired'])
                self.assertFalse(result['pages'][0]['scanPage'])

    def test_mask_outside_base_or_unknown_geometry_is_not_exempt(self):
        base = dict(elementId='base', imageMaskStatus='false', regionStatus='known',
                    pageCoverage=dict(area=.96, width=.96, height=1),
                    visiblePolygon=[(0, 0), (96, 0), (96, 100), (0, 100)])
        mask = dict(elementId='mask', imageMaskStatus='true', regionStatus='known',
                    visiblePolygon=[(95, 0), (100, 0), (100, 10), (95, 10)])
        self.assertIsNone(_scan_evidence([base, mask]))
        mask['regionStatus'] = 'unknown'
        self.assertIsNone(_scan_evidence([base, mask]))


if __name__ == '__main__': unittest.main()
