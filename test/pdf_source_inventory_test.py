"""Physical PDF occurrences and whole-page fallback, independent of review approval."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject, ArrayObject, NumberObject
from pdf_visual_probe import build_fixture, build_annotation_fixture

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'resources/project-shell/tools'))
from pdf_source import inventory_pdf, retain_pdf_appearance
from source_coverage import extraction_coverage, valid_coverage


class PdfInventoryTests(unittest.TestCase):
    def test_appearance_approval_does_not_close_uninterpreted_annotations(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_annotation_fixture(directory); inventory = inventory_pdf(source)
            record = {'format': 'pdf', 'sourceSha256': inventory['sourceSha256'], 'lastProcessed': {
                'canonicalTextSha256': 'b' * 64, 'locationMapSha256': 'c' * 64}}
            location_map = {'pdfInventory': inventory, 'pdfAppearanceReviews': {
                page['elementId']: {'status': 'reviewed'} for page in inventory['pages']}}
            coverage = extraction_coverage(source, record, location_map)
            rows = {row['id']: row for row in coverage['domains']}
            self.assertEqual(rows['appearance']['status'], 'reviewed')
            self.assertEqual(rows['pdf-uninterpreted-content']['status'], 'pending')
            self.assertEqual(rows['pdf-uninterpreted-content']['presence'], 'unknown')
            self.assertEqual(rows['pdf-uninterpreted-content']['occurrenceCount'], 1)
            self.assertTrue(valid_coverage(coverage, 'pdf'))
    def test_ocr_retention_requires_published_same_source_whole_page_decision(self):
        with tempfile.TemporaryDirectory() as directory:
            inventory = inventory_pdf(build_fixture(directory)); page = inventory['pages'][0]
            decision = dict(sourceSha256=inventory['sourceSha256'], elementId=page['elementId'], pageNumber=1,
                status='reviewed', note='Original chart inspected', basis='Whole original page, same context',
                reviewScope='whole_physical_page', text='Bars show 12 and 7.', textOrigin='visual_description')
            old = dict(sourceSha256=inventory['sourceSha256'], pdfAppearanceReviews={page['elementId']: decision},
                entries=[dict(kind='pdf-appearance-review', elementId=page['elementId'], sourceLocation='page[1]',
                    textOrigin='visual_description', parsedTextLineStart=1, parsedTextLineEnd=1)])
            lines, entries = ['New OCR text'], []
            self.assertEqual(retain_pdf_appearance(inventory, old, decision['text'] + '\n', lines, entries), old['pdfAppearanceReviews'])
            self.assertEqual(lines, ['New OCR text', '', decision['text']])
            self.assertEqual(entries[0]['parsedTextLineStart'], 3)
            with self.assertRaisesRegex(ValueError, 'text changed'):
                retain_pdf_appearance(inventory, old, 'Different published text\n', [], [])
            with self.assertRaisesRegex(ValueError, 'whole-page basis'):
                retain_pdf_appearance(inventory, {**old, 'pdfAppearanceReviews': {page['elementId']: {**decision, 'reviewScope': 'crop'}}}, decision['text'], [], [])
            self.assertEqual(retain_pdf_appearance(inventory, {**old, 'sourceSha256': 'a' * 64}, decision['text'], [], []), {})

    def test_ocr_completion_without_inventory_does_not_invent_visual_coverage(self):
        record = {'format': 'pdf', 'sourceSha256': 'a' * 64, 'lastProcessed': {
            'canonicalTextSha256': 'b' * 64, 'locationMapSha256': 'c' * 64,
            'ocrReviewStatus': 'complete', 'ocrUnresolvedCount': 0}}
        location_map = {'pageCount': 2, 'entries': [{'sourceLocation': 'page[1]'}, {'sourceLocation': 'page[2]'}]}
        coverage = extraction_coverage(Path('fixture.pdf'), record, location_map)
        rows = {row['id']: row for row in coverage['domains']}
        self.assertEqual(rows['text']['status'], 'reviewed')
        self.assertEqual(rows['appearance']['status'], 'pending')
        self.assertEqual(rows['attachments']['status'], 'pending')
        self.assertTrue(valid_coverage(coverage, 'pdf'))
        for adapter in ('pdf:1', 'pdf:2'):
            coverage['adapter'] = adapter
            self.assertFalse(valid_coverage(coverage, 'pdf'))
        record['format'] = 'image'
        image_coverage = extraction_coverage(Path('fixture.png'), record, location_map)
        self.assertEqual(image_coverage['domains'][0]['status'], 'reviewed')

    def test_mixed_fixture_preserves_physical_pages_and_distinct_shared_image_occurrences(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory); original = source.read_bytes()
            reader = PdfReader(source)
            self.assertIn('Selectable evidence', reader.pages[0].extract_text())
            self.assertIn('Vector evidence', reader.pages[1].extract_text())
            self.assertEqual(reader.pages[2].extract_text().strip(), '')
            self.assertIn('fixture-note.txt', reader.attachments)
            result = inventory_pdf(source)
            self.assertEqual(result['pageCount'], 3)
            self.assertEqual([p['sourceLocation'] for p in result['pages']], ['page[1]', 'page[2]', 'page[3]'])
            self.assertEqual(result['pages'][1]['rotation'], 90)
            self.assertEqual(result['pages'][1]['cropBox'], [20, 30, 580, 760])
            self.assertEqual(result['pages'][1]['vectorPaintOperations'], 3)
            self.assertEqual(result['pages'][2]['textShowingOperations'], 0)
            self.assertEqual(len(result['images']), 3)
            self.assertEqual(len({i['elementId'] for i in result['images']}), 3)
            self.assertEqual(result['images'][0]['resourceIdentity'], result['images'][1]['resourceIdentity'])
            self.assertNotEqual(result['images'][0]['resourceIdentity'], result['images'][2]['resourceIdentity'])
            self.assertTrue(all(p['appearanceStatus'] == 'pending' and p['componentCoverage'] == 'unknown' for p in result['pages']))
            self.assertTrue(all(i['regionStatus'] == 'known' and len(i['region']) == 4 for i in result['images']))
            self.assertEqual(result['attachmentsStatus'], 'complete')
            self.assertEqual(result['attachments']['coverage'], 'reachable_structural_holders')
            self.assertEqual(result['attachments']['items'][0]['name'], 'fixture-note.txt')
            self.assertTrue(result['attachments']['items'][0]['embedded'])
            self.assertIn('attachment_not_processed', [g['reason'] for g in result['gaps']])
            self.assertEqual(source.read_bytes(), original)
            source.write_bytes(original + b'\n% new source version\n')
            changed = inventory_pdf(source)
            self.assertNotEqual(changed['pages'][0]['elementId'], result['pages'][0]['elementId'])
            self.assertNotEqual(changed['images'][0]['elementId'], result['images'][0]['elementId'])

    def test_nested_forms_count_invocations_and_do_not_inherit_explicit_empty_resources(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory)
            writer = PdfWriter(clone_from=source)
            page = writer.pages[0]
            shared = page['/Resources']['/XObject'].raw_get('/Shared')
            form = DecodedStreamObject()
            form.set_data(b'/Shared Do')
            form.update({NameObject('/Subtype'): NameObject('/Form'),
                NameObject('/BBox'): ArrayObject([NumberObject(v) for v in (0, 0, 300, 180)]),
                NameObject('/Resources'): DictionaryObject({NameObject('/XObject'): DictionaryObject({NameObject('/Shared'): shared})})})
            form_ref = writer._add_object(form)
            page['/Resources']['/XObject'][NameObject('/Wrapped')] = form_ref
            stream = DecodedStreamObject(); stream.set_data(b'/Wrapped Do /Wrapped Do')
            page[NameObject('/Contents')] = writer._add_object(stream)
            writer.write(source)
            result = inventory_pdf(source)
            images = [i for i in result['images'] if i['pageNumber'] == 1]
            self.assertEqual(len(images), 2)
            self.assertNotEqual(images[0]['elementId'], images[1]['elementId'])
            self.assertEqual(images[0]['resourceIdentity'], images[1]['resourceIdentity'])
            self.assertTrue(all('/form/' in i['structuralPath'] for i in images))
            form[NameObject('/Resources')] = DictionaryObject()
            writer.write(source); writer.close()
            result = inventory_pdf(source)
            self.assertFalse(any(i['pageNumber'] == 1 for i in result['images']))
            self.assertEqual(sum(g['reason'] == 'missing_xobject' for g in result['gaps']), 2)

    def test_cyclic_form_is_an_explicit_gap_and_limits_return_partial_without_source_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory)
            writer = PdfWriter(clone_from=source)
            form = DecodedStreamObject(); form.set_data(b'/Self Do')
            form[NameObject('/Subtype')] = NameObject('/Form')
            ref = writer._add_object(form)
            form[NameObject('/Resources')] = DictionaryObject({NameObject('/XObject'): DictionaryObject({NameObject('/Self'): ref})})
            page = writer.pages[0]
            page['/Resources']['/XObject'][NameObject('/Loop')] = ref
            stream = DecodedStreamObject(); stream.set_data(b'/Loop Do')
            page[NameObject('/Contents')] = writer._add_object(stream)
            writer.write(source); writer.close()
            original = source.read_bytes()
            result = inventory_pdf(source)
            self.assertIn('cyclic_form', [g['reason'] for g in result['gaps']])
            self.assertEqual(result['pages'][0]['appearanceStatus'], 'not_required')
            self.assertIn('cyclic_form', [g['reason'] for g in result['gaps']])
            with patch('pdf_source.MAX_OPERATIONS', 1):
                limited = inventory_pdf(source)
                self.assertFalse(limited['scanComplete'])
                self.assertEqual(limited['pages'][0]['appearanceBasis'], 'inventory_incomplete')
                self.assertIn('inventory_resource_limit', [g['reason'] for g in limited['gaps']])
            with patch('pdf_source.MAX_ATTACHMENT_NODES', 0):
                limited = inventory_pdf(source)
                self.assertEqual(limited['attachmentsStatus'], 'unknown')
                self.assertIn('attachment_scan_node_limit', [g['reason'] for g in limited['attachments']['gaps']])
            self.assertEqual(source.read_bytes(), original)

    def test_encrypted_pdf_is_rejected_without_modifying_original(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory)
            writer = PdfWriter(clone_from=source); writer.encrypt('secret')
            writer.write(source); writer.close()
            original = source.read_bytes()
            with self.assertRaisesRegex(ValueError, 'Encrypted PDF'):
                inventory_pdf(source)
            self.assertEqual(source.read_bytes(), original)

    def test_attachment_name_tree_children_and_cycles_remain_separate_gaps(self):
        with tempfile.TemporaryDirectory() as directory:
            source = build_fixture(directory)
            writer = PdfWriter(clone_from=source)
            names = writer.root_object['/Names']
            leaf = names.raw_get('/EmbeddedFiles')
            parent = DictionaryObject()
            ref = writer._add_object(parent)
            parent[NameObject('/Kids')] = ArrayObject([leaf, ref])
            names[NameObject('/EmbeddedFiles')] = ref
            writer.write(source); writer.close()
            result = inventory_pdf(source)
            self.assertEqual(len(result['attachments']['items']), 1)
            self.assertEqual(result['attachments']['items'][0]['name'], 'fixture-note.txt')
            reasons = {gap['reason'] for gap in result['attachments']['gaps']}
            self.assertEqual(reasons, {'attachment_not_processed', 'repeated_attachment_name_tree_node'})
            self.assertTrue(result['scanComplete'])
            self.assertEqual(result['attachmentsStatus'], 'unknown')
            self.assertTrue(all(page['appearanceStatus'] == 'pending' for page in result['pages']))


if __name__ == '__main__': unittest.main()
