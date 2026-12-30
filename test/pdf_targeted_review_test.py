"""Targeted PDF obligations: physical geometry, scans and optional vectors."""
from pathlib import Path
import sys
import tempfile
import unittest
import importlib.util
import json
from contextlib import ExitStack, contextmanager
from unittest.mock import patch
from pypdf import PdfWriter, PdfReader
from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject, ArrayObject, NumberObject, TextStringObject

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from pdf_source import inventory_pdf, attachment_inventory
from source_coverage import extraction_coverage, source_coverage_complete


def scanned_fixture(root, count=111):
    source = fixture(root, b'q 560 0 0 730 20 30 cm /I Do Q BT /F1 12 Tf 40 100 Td (Readable evidence for controlled scan) Tj ET')
    from pypdf import PdfReader
    reader = PdfReader(source)
    writer = PdfWriter()
    for _ in range(count): writer.add_page(reader.pages[0])
    writer.write(source); writer.close()
    return source


def fixture(root, commands, form=False, crop=(20, 30, 580, 760), rotation=0):
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    page.cropbox = ArrayObject([NumberObject(v) for v in crop])
    page[NameObject('/Rotate')] = NumberObject(rotation)
    image = DecodedStreamObject(); image.set_data(b'\x80\x80\x80')
    image.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
                  NameObject('/Width'): NumberObject(1), NameObject('/Height'): NumberObject(1),
                  NameObject('/ColorSpace'): NameObject('/DeviceRGB'), NameObject('/BitsPerComponent'): NumberObject(8)})
    font = writer._add_object(DictionaryObject({NameObject('/Type'): NameObject('/Font'),
        NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')}))
    resources = DictionaryObject({NameObject('/XObject'): DictionaryObject({NameObject('/I'): writer._add_object(image)}),
        NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
    if form:
        wrapped = DecodedStreamObject(); wrapped.set_data(commands)
        wrapped.update({NameObject('/Subtype'): NameObject('/Form'), NameObject('/Resources'): resources,
                        NameObject('/BBox'): ArrayObject([NumberObject(v) for v in crop])})
        resources = DictionaryObject({NameObject('/XObject'): DictionaryObject({NameObject('/F'): writer._add_object(wrapped)})})
        commands = b'/F Do'
    page[NameObject('/Resources')] = resources
    stream = DecodedStreamObject(); stream.set_data(commands)
    page[NameObject('/Contents')] = writer._add_object(stream)
    path = Path(root) / 'targeted.pdf'; writer.write(path); writer.close()
    return path


def synthetic_azure_page(text='Original machine transcription', low_words=21, rotation=0):
    from azure_ocr_layout import reconstruct
    page = dict(pageNumber=1,width=8.5,height=11,unit='inch',angle=-rotation,
                lines=[dict(content=text,polygon=[1,1,7,1,7,1.2,1,1.2])],
                words=[dict(content='word',confidence=.69 if i < low_words else .99) for i in range(100)])
    layout = reconstruct(page)
    # Fixture callers choose quality and layout signals independently; the
    # initial review queue uses the content-word confidence rule.
    if low_words <= 20: layout['reviewReasons'] = []
    return page, layout


@contextmanager
def reviewed_ocr_fixture(status='corrected', rotation=0, publish_review=True, low_words=21, independent_image=False,
                         commands=None, initial_vision_pages=None, page_count=1, initial_quality_reasons=None):
    spec = importlib.util.spec_from_file_location('ocr_recovery', Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/ocr-source.py')
    ocr = importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
    with tempfile.TemporaryDirectory() as directory, ExitStack() as mocks:
        root = Path(directory).resolve(); (root / 'sources').mkdir()
        source = fixture(root / 'sources', commands if commands is not None else b'q 100 0 0 100 20 30 cm /I Do Q' if independent_image else b'q 560 0 0 730 20 30 cm /I Do Q')
        if page_count > 1:
            writer = PdfWriter(clone_from=source)
            for _ in range(page_count - 1): writer.add_page(writer.pages[0])
            writer.write(source); writer.close()
        relative = source.relative_to(root).as_posix()
        words = [{'text': 'word', 'confidence': 69 if i < low_words else 99} for i in range(100)]
        def render(_source, _number, target):
            from PIL import Image
            target.parent.mkdir(parents=True, exist_ok=True)
            image = Image.new('RGB', (85, 110)); image.save(target)
            return image
        mocks.enter_context(patch.object(ocr, 'verify_runtime', side_effect=AssertionError('Local OCR must not run')))
        renderer = mocks.enter_context(patch.object(ocr, 'save_pdf_page', side_effect=render))
        def prepare(_root, _original, _binding, pages, _frames, _languages, *, restart=None):
            # Cropped PDFs prepare a snapshot before Azure. Keep snapshot
            # recovery coverage separate from direct-PDF deferred tests.
            results = {}
            for n in pages:
                prepared = root / '.editorlm' / f'prepared-{n}.png'
                if not prepared.exists(): renderer(source, n-1, prepared).close()
                raw, layout = synthetic_azure_page(low_words=low_words, rotation=rotation)
                layout['preparedImagePath'] = prepared.relative_to(root).as_posix()
                results[n] = raw, layout
            return results
        mocks.enter_context(patch.object(ocr.azure_ocr, 'prepare', side_effect=prepare))
        recognizer = mocks.enter_context(patch.object(ocr.azure_ocr, 'publish_page', side_effect=ocr.azure_ocr.publish_page))
        mocks.enter_context(patch.object(ocr.azure_ocr, 'orient_review_image', side_effect=ocr.azure_ocr.orient_review_image))
        from source_state import create_source_lifecycle, empty_source_registry
        sha = ocr.file_fingerprint(source)
        registry = dict(empty_source_registry(), sources={relative: dict(create_source_lifecycle(sha), sourceSha256=sha, format='pdf')})
        state = root / '.editorlm/state/source-registry.json'; state.parent.mkdir(parents=True)
        state.write_text(json.dumps(registry))
        if initial_quality_reasons is None:
            ocr.process_ocr(root, relative, source, registry, agent_vision_pages=initial_vision_pages)
        else:
            with patch.object(ocr, 'text_anomalies', return_value=initial_quality_reasons):
                ocr.process_ocr(root, relative, source, registry, agent_vision_pages=initial_vision_pages)
        record = registry['sources'][relative]
        correction = dict(sourceBinding=ocr.source_content_binding(record), itemId='page-0001', status=status, textOrigin='original_verified')
        if status == 'corrected': correction['reviewedText'] = 'Verified corrected transcription that must survive recovery.'
        if status == 'unresolved': correction.update(reviewedText='Partly read transcription.', note='One word still needs review.')
        if low_words > 20:
            (root / record['ocrPending']['correctionsPath']).write_text(json.dumps(correction) + '\n')
        if publish_review: ocr.complete_review(root, relative, source, registry)
        yield root, source, relative, registry, ocr, renderer, recognizer


class TargetedPdfTests(unittest.TestCase):
    def test_cached_ocr_publication_refreshes_an_obsolete_derived_coverage_hold(self):
        with reviewed_ocr_fixture(publish_review=False, low_words=20,
                initial_quality_reasons=['old-layout-review']) as (root, source, relative, registry, ocr, renderer, recognizer):
            state = root / '.editorlm/state/source-registry.json'
            # Reproduce a publication made by the old preservation bug: the
            # current queue is empty, but coverage still carries the old hold.
            with patch.object(ocr, 'unchanged_deferred_publication', return_value=False), \
                    patch('registry_state.obsolete_ocr_text_hold', return_value=False):
                ocr.process_ocr(root, relative, source, json.loads(state.read_text()))
            before = json.loads(state.read_text())['sources'][relative]
            self.assertEqual(before['lastProcessed']['ocrReviewPendingCount'], 0)
            self.assertEqual(before['versions']['v1']['domains']['completion']['status'], 'pending')
            recognized, rendered = recognizer.call_count, renderer.call_count
            ocr.process_ocr(root, relative, source, json.loads(state.read_text()))
            after = json.loads(state.read_text())['sources'][relative]
            self.assertEqual(after['versions']['v1']['domains']['completion']['status'], 'not_required')
            self.assertEqual(after['lastProcessed']['canonicalTextSha256'], before['lastProcessed']['canonicalTextSha256'])
            self.assertEqual(after['lastProcessed']['ocrRecordedDecisionCount'], 0)
            self.assertEqual((recognizer.call_count, renderer.call_count), (recognized, rendered))

    def test_reclassified_ocr_clears_only_derived_text_hold_without_review_or_recognition(self):
        for independent_image in (False, True):
            with self.subTest(independent_image=independent_image), reviewed_ocr_fixture(
                    publish_review=False, low_words=20, independent_image=independent_image,
                    initial_quality_reasons=['old-layout-review']) as (root, source, relative, registry, ocr, renderer, recognizer):
                state = root / '.editorlm/state/source-registry.json'
                before = json.loads(state.read_text())['sources'][relative]
                self.assertEqual(before['lastProcessed']['ocrReviewPendingCount'], 1)
                old_text = next(d for d in before['lastProcessed']['coverage']['domains'] if d['id'] == 'text')
                self.assertEqual(old_text['pendingOcrPages'], 1)
                recognized, rendered = recognizer.call_count, renderer.call_count
                with patch.object(ocr, 'unchanged_deferred_publication', return_value=False):
                    ocr.process_ocr(root, relative, source, json.loads(state.read_text()))
                after = json.loads(state.read_text())['sources'][relative]
                processed = after['lastProcessed']
                self.assertEqual(processed['ocrRequiredReviewCount'], 0)
                self.assertEqual(processed['ocrRecordedDecisionCount'], 0)
                self.assertEqual(processed['canonicalTextSha256'], before['lastProcessed']['canonicalTextSha256'])
                self.assertEqual((recognizer.call_count, renderer.call_count), (recognized, rendered))
                text = next(d for d in processed['coverage']['domains'] if d['id'] == 'text')
                self.assertEqual(text['status'], 'reviewed')
                self.assertNotIn('pendingOcrPages', text)
                self.assertEqual(after['versions']['v1']['domains']['completion']['status'],
                                 'pending' if independent_image else 'not_required')

    def test_zero_ocr_obligations_close_without_claiming_visual_review(self):
        for independent_image in (False, True):
            with self.subTest(independent_image=independent_image), reviewed_ocr_fixture(
                    publish_review=False, low_words=20, independent_image=independent_image) as (root, source, relative, registry, ocr, *_):
                record = json.loads((root / '.editorlm/state/source-registry.json').read_text())['sources'][relative]
                processed = record['lastProcessed']
                self.assertEqual(processed['ocrReviewStatus'], 'complete')
                self.assertEqual(processed['ocrRequiredReviewCount'], 0)
                self.assertEqual(processed['ocrRecordedDecisionCount'], 0)
                self.assertTrue(processed['kind'].endswith('-unreviewed'))
                self.assertNotIn('ocrPending', record)
                self.assertEqual(record['versions']['v1']['domains']['completion']['status'],
                                 'pending' if independent_image else 'not_required')
                manifest = json.loads((root / processed['ocrManifestPath']).read_text())
                self.assertNotIn('reviewCompletedAt', manifest)
                locations = json.loads((root / processed['locationMapPath']).read_text())
                self.assertTrue(all(entry.get('visualReviewStatus') != 'verified' for entry in locations['entries']))
                self.assertIn('Original machine transcription', (root / processed['parsedTextPath']).read_text())

    def test_attachment_holders_cover_pages_annotations_structure_and_external_specs_without_reading_payloads(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'')
            writer = PdfWriter(clone_from=source)
            def spec(name, embedded=True):
                item = DictionaryObject({NameObject('/Type'): NameObject('/Filespec'), NameObject('/F'): TextStringObject(name)})
                if embedded:
                    payload = DecodedStreamObject(); payload.set_data(b'private attachment content')
                    item[NameObject('/EF')] = DictionaryObject({NameObject('/F'): writer._add_object(payload)})
                return writer._add_object(item)
            page = writer.pages[0]
            page[NameObject('/AF')] = ArrayObject([spec('page.txt')])
            page[NameObject('/Annots')] = ArrayObject([writer._add_object(DictionaryObject({
                NameObject('/Subtype'): NameObject('/FileAttachment'), NameObject('/FS'): spec('annotation.txt')}))])
            structure = DictionaryObject({NameObject('/AF'): ArrayObject([spec('structure.txt')])})
            structure_ref = writer._add_object(structure)
            # Legitimate back references must terminate without hiding holders.
            structure[NameObject('/P')] = writer.root_object.indirect_reference
            writer.root_object[NameObject('/StructTreeRoot')] = structure_ref
            writer.root_object[NameObject('/AF')] = ArrayObject([spec('https://example.invalid/external.txt', False)])
            writer.write(source); writer.close()
            original = source.read_bytes()
            with patch.object(DecodedStreamObject, 'get_data', side_effect=AssertionError('Payload must not be opened')):
                inventory = attachment_inventory(PdfReader(source), lambda location: location)
            self.assertTrue(inventory['scanComplete'])
            self.assertEqual({item['name'] for item in inventory['items']},
                {'page.txt', 'annotation.txt', 'structure.txt', 'https://example.invalid/external.txt'})
            locations = [item['structuralPath'] for item in inventory['items']]
            self.assertTrue(any('/Annots[1]/FS' in location for location in locations))
            self.assertTrue(any('/StructTreeRoot/AF[1]' in location for location in locations))
            self.assertFalse(next(item for item in inventory['items'] if item['name'].startswith('https:'))['embedded'])
            self.assertEqual(source.read_bytes(), original)

    def test_attachment_scan_limits_and_invalid_holders_never_certify_absence(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'')
            writer = PdfWriter(clone_from=source)
            writer.pages[0][NameObject('/AF')] = TextStringObject('invalid array')
            writer.write(source); writer.close()
            result = inventory_pdf(source)
            self.assertEqual(result['attachmentsStatus'], 'unknown')
            self.assertTrue(any(g['reason'] == 'invalid_associated_files' and '/AF' in g['structuralPath'] for g in result['gaps']))
            writer = PdfWriter(clone_from=source)
            del writer.pages[0]['/AF']
            branch = writer.root_object
            for _ in range(35):
                child = DictionaryObject(); branch[NameObject('/Nested')] = child; branch = child
            writer.write(source); writer.close()
            result = inventory_pdf(source)
            self.assertFalse(result['attachments']['scanComplete'])
            self.assertIn('attachment_scan_depth_limit', [g['reason'] for g in result['gaps']])

    def test_attachment_budget_only_is_visible_unknown_but_findings_and_failures_block(self):
        from copy import deepcopy
        with tempfile.TemporaryDirectory() as root:
            source = fixture(root, b'BT /F1 12 Tf 40 100 Td (Readable evidence) Tj ET')
            with patch('pdf_source.MAX_ATTACHMENT_NODES', 0):
                limited = inventory_pdf(source)

            def coverage_for(inventory):
                record = {'format': 'pdf', 'sourceSha256': inventory['sourceSha256'], 'lastProcessed': {
                    'sourceSha256': inventory['sourceSha256'], 'canonicalTextSha256': 'b'*64,
                    'locationMapSha256': 'c'*64, 'ocrReviewStatus': 'complete', 'ocrUnresolvedCount': 0}}
                record['lastProcessed']['coverage'] = extraction_coverage(source, record, {'pdfInventory': inventory})
                return record

            record = coverage_for(limited)
            rows = {row['id']: row for row in record['lastProcessed']['coverage']['domains']}
            self.assertTrue(source_coverage_complete(record))
            self.assertEqual(rows['attachments']['presence'], 'unknown')
            self.assertEqual(rows['attachments']['status'], 'pending')
            self.assertFalse(rows['attachments']['scanned'])
            self.assertFalse(rows['attachments']['completionRequired'])
            self.assertEqual(rows['attachments']['inventoryBasis'], 'attachment_scan_limit_no_findings')
            self.assertEqual(rows['attachments']['scanLimits'], limited['attachments']['gaps'])
            self.assertNotIn('pdf-uninterpreted-content', rows)
            self.assertIn('does not certify absence', rows['attachments']['note'])
            for reason in ('attachment_holder_unreadable', 'invalid_attachment_specification',
                           'repeated_attachment_name_tree_node'):
                with self.subTest(focused_failure=reason):
                    failed = deepcopy(limited)
                    gap = {'reason': reason, 'structuralPath': 'catalog/Names/EmbeddedFiles'}
                    failed['attachments']['gaps'].append(gap)
                    failed['gaps'].append(gap)
                    failed_record = coverage_for(failed)
                    self.assertFalse(source_coverage_complete(failed_record))
                    failed_rows = {row['id']: row for row in failed_record['lastProcessed']['coverage']['domains']}
                    self.assertIn('pdf-uninterpreted-content', failed_rows)
                    self.assertNotEqual(failed_rows['attachments'].get('completionRequired'), False)

            writer = PdfWriter(clone_from=source)
            branch = writer.root_object
            for _ in range(35):
                child = DictionaryObject(); branch[NameObject('/Nested')] = child; branch = child
            writer.write(source); writer.close()
            deep = inventory_pdf(source)
            self.assertTrue(source_coverage_complete(coverage_for(deep)))
            self.assertIn('attachment_scan_depth_limit', [g['reason'] for g in deep['attachments']['gaps']])
            writer = PdfWriter(clone_from=source)
            writer.add_attachment('evidence.txt', b'Actual attachment remains a mandatory finding.')
            writer.write(source); writer.close()
            found = inventory_pdf(source)
            self.assertTrue(found['attachments']['items'])
            self.assertFalse(found['attachments']['scanComplete'])
            self.assertFalse(source_coverage_complete(coverage_for(found)))

    def test_ocr_run_publishes_text_before_review_and_failed_completion_preserves_it(self):
        spec = importlib.util.spec_from_file_location('ocr_publication', Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/ocr-source.py')
        ocr = importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as directory, ExitStack() as mocks:
            root = Path(directory).resolve(); (root / 'sources').mkdir()
            source = fixture(root / 'sources', b'q 560 0 0 730 20 30 cm /I Do Q')
            relative = source.relative_to(root).as_posix()
            original_bytes = source.read_bytes()
            words = [{'text': 'word', 'confidence': 69 if i < 21 else 99} for i in range(100)]
            def render(_source, _number, target):
                from PIL import Image
                target.parent.mkdir(parents=True, exist_ok=True)
                image = Image.new('RGB', (85, 110)); image.save(target)
                return image
            mocks.enter_context(patch.object(ocr, 'verify_runtime', side_effect=AssertionError('Local OCR must not run')))
            mocks.enter_context(patch.object(ocr, 'save_pdf_page', side_effect=render))
            mocks.enter_context(patch.object(ocr.azure_ocr, 'prepare', side_effect=lambda _root, _original, _binding, pages, _frames, _languages: {
                n: synthetic_azure_page('Useful but unverified OCR evidence') for n in pages}))
            from source_state import create_source_lifecycle, empty_source_registry
            sha = ocr.file_fingerprint(source)
            registry = dict(empty_source_registry(), sources={relative: dict(create_source_lifecycle(sha), sourceSha256=sha)})
            (root / '.editorlm/state').mkdir(parents=True)
            (root / '.editorlm/state/source-registry.json').write_text(json.dumps(registry))
            ocr.process_ocr(root, relative, source, registry)
            state_path = root / '.editorlm/state/source-registry.json'
            record = json.loads(state_path.read_text())['sources'][relative]
            p = record['lastProcessed']
            self.assertEqual(p['ocrReviewStatus'], 'required')
            self.assertEqual(p['ocrReviewPendingCount'], 1)
            self.assertEqual(p['canonicalTextSha256'], ocr.file_fingerprint(root / p['parsedTextPath']))
            self.assertIn('Useful but unverified', (root / p['parsedTextPath']).read_text())
            location_map = json.loads((root / p['locationMapPath']).read_text())
            self.assertEqual(location_map['entries'][0]['kind'], 'ocr-unreviewed')
            self.assertEqual(location_map['entries'][0]['ocrReviewReasons'], ['azure-low-confidence'])
            queue = json.loads((root / record['ocrPending']['reviewQueuePath']).read_text())
            self.assertEqual(len(queue['items']), 1)
            before = state_path.read_bytes()
            with self.assertRaisesRegex(ValueError, 'review is incomplete'):
                ocr.complete_review(root, relative, source, registry)
            self.assertEqual(state_path.read_bytes(), before)
            corrections = root / record['ocrPending']['correctionsPath']
            corrections.write_text(json.dumps({'sourceBinding': ocr.source_content_binding(record), 'itemId': 'page-0001', 'status': 'confirmed'}) + '\n')
            # Simulate the original changing between preparation and commit.
            # Neither registry nor manifest may claim the review was committed.
            save = ocr.save_state
            def reject_commit(*args):
                source.write_bytes(source.read_bytes() + b'\n% changed during commit\n')
                return save(*args)
            with patch.object(ocr, 'save_state', side_effect=reject_commit):
                with self.assertRaisesRegex(ValueError, 'Source changed during processing'):
                    ocr.complete_review(root, relative, source, registry)
            self.assertEqual(state_path.read_bytes(), before)
            self.assertEqual(json.loads((root / p['ocrManifestPath']).read_text())['reviewStatus'], 'required')
            self.assertEqual(registry['sources'][relative]['lastProcessed']['parsedTextPath'], p['parsedTextPath'])
            self.assertEqual(registry['sources'][relative]['lastProcessed']['ocrReviewStatus'], 'required')
            old_manifest = root / p['ocrManifestPath']
            protected = {file: file.read_bytes() for file in (old_manifest, corrections, root / p['parsedTextPath'], root / p['locationMapPath'])}
            # Identical original bytes under a newly registered identity must not
            # inherit the earlier identity's page decisions or overwrite its evidence.
            source.write_bytes(original_bytes)
            replacement = dict(create_source_lifecycle(sha), sourceSha256=sha)
            registry = dict(empty_source_registry(), sources={relative: replacement})
            state_path.write_text(json.dumps(registry))
            ocr.process_ocr(root, relative, source, registry)
            current = json.loads(state_path.read_text())['sources'][relative]
            self.assertNotEqual(current['lastProcessed']['ocrManifestPath'], p['ocrManifestPath'])
            self.assertEqual(current['lastProcessed']['ocrReviewPendingCount'], 1)
            self.assertEqual((root / current['ocrPending']['correctionsPath']).read_text(), '')
            for file, content in protected.items():
                self.assertEqual(file.read_bytes(), content)

    def test_reviewed_ocr_recovers_only_missing_artifacts_and_preserves_decisions_and_prior_generations(self):
        for damage in ('queue', 'map', 'canonical', 'image', 'raw', 'azure', 'layout', 'none'):
            with self.subTest(damage=damage), reviewed_ocr_fixture() as (root, source, relative, registry, ocr, renderer, recognizer):
                before = registry['sources'][relative]['lastProcessed'].copy()
                manifest_path = root / before['ocrManifestPath']
                manifest = json.loads(manifest_path.read_text())
                page = manifest['pages'][0]
                paths = dict(queue=manifest_path.parent / 'review-queue.json', map=root / before['locationMapPath'],
                             canonical=root / before['parsedTextPath'], image=root / page['imagePath'], raw=root / page['rawTextPath'], azure=root / page['rawAzurePath'], layout=root / page['rawLayoutPath'])
                protected = {file: file.read_bytes() for file in root.glob('.editorlm/processed/**/*') if file.is_file() and file.name != 'OCR_REVIEW.md'}
                expected_text = paths['canonical'].read_text()
                if damage != 'none': paths[damage].unlink(); protected.pop(paths[damage])
                ocr.process_ocr(root, relative, source, registry)
                current = registry['sources'][relative]['lastProcessed']
                self.assertEqual((root / current['parsedTextPath']).read_text(), expected_text)
                self.assertEqual(current['ocrReviewPendingCount'], 0)
                ocr.complete_review(root, relative, source, registry)
                self.assertEqual(registry['sources'][relative]['versions']['v1']['domains']['completion']['status'], 'finished')
                self.assertNotEqual(current['ocrManifestPath'], before['ocrManifestPath'])
                self.assertEqual(recognizer.call_count, 2 if damage in ('raw', 'azure', 'layout') else 1)
                self.assertEqual(renderer.call_count, 2 if damage == 'image' else 1)
                for file, content in protected.items(): self.assertEqual(file.read_bytes(), content)

    def test_render_only_recovery_preserves_the_orientation_of_the_reused_ocr_coordinates(self):
        with reviewed_ocr_fixture(rotation=90) as (root, source, relative, registry, ocr, renderer, recognizer):
            old = json.loads((root / registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())['pages'][0]
            (root / old['imagePath']).unlink()
            ocr.process_ocr(root, relative, source, registry)
            page = json.loads((root / registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())['pages'][0]
            self.assertEqual(page['artifactHashes']['imagePath'], old['artifactHashes']['imagePath'])
            self.assertEqual(page['rotationApplied'], 90)
            self.assertEqual(recognizer.call_count, 1)

    def test_confirmed_text_is_retained_only_when_regenerated_raw_text_matches_its_bound_hash(self):
        for changed in (False, True):
            with self.subTest(changed=changed), reviewed_ocr_fixture('confirmed') as (root, source, relative, registry, ocr, renderer, recognizer):
                previous = registry['sources'][relative]['lastProcessed']
                manifest = json.loads((root / previous['ocrManifestPath']).read_text())
                raw = root / manifest['pages'][0]['rawTextPath']; raw.unlink()
                recognize = recognizer.side_effect
                if changed:
                    def different(*args):
                        result = recognize(*args)
                        args[0].with_suffix('.txt').write_text('Changed machine transcription')
                        return result
                    recognizer.side_effect = different
                ocr.process_ocr(root, relative, source, registry)
                current = registry['sources'][relative]['lastProcessed']
                self.assertEqual(current['ocrReviewPendingCount'], 1 if changed else 0)
                self.assertEqual(renderer.call_count, 1)
                self.assertEqual(recognizer.call_count, 2)

    def test_runtime_change_keeps_corrected_transcription_without_reprocessing(self):
        with reviewed_ocr_fixture() as (root, source, relative, registry, ocr, renderer, recognizer):
            previous = registry['sources'][relative]['lastProcessed'].copy()
            text = (root / previous['parsedTextPath']).read_text()
            with patch.object(ocr.azure_ocr, 'SIGNATURE', 'new-runtime'):
                ocr.process_ocr(root, relative, source, registry)
            current = registry['sources'][relative]['lastProcessed']
            self.assertEqual((root / current['parsedTextPath']).read_text(), text)
            self.assertEqual(current['ocrReviewPendingCount'], 0)
            self.assertEqual(recognizer.call_count, 1)
            self.assertEqual(renderer.call_count, 1)

    def test_repeated_recovery_uses_the_latest_registered_decisions_not_an_older_runtime_cache(self):
        with reviewed_ocr_fixture('unresolved') as (root, source, relative, registry, ocr, renderer, recognizer):
            ocr.process_ocr(root, relative, source, registry)
            current = registry['sources'][relative]
            log = (root / current['lastProcessed']['ocrManifestPath']).parent / 'corrections.jsonl'
            decision = dict(sourceBinding=ocr.source_content_binding(current), itemId='page-0001', status='corrected', textOrigin='original_verified', reviewedText='The latest checked transcription.')
            with log.open('a', encoding='utf-8') as output: output.write(json.dumps(decision) + '\n')
            ocr.complete_review(root, relative, source, registry)
            old_log = log.read_bytes()
            ocr.process_ocr(root, relative, source, registry)
            text = (root / registry['sources'][relative]['lastProcessed']['parsedTextPath']).read_text()
            self.assertIn('The latest checked transcription.', text)
            self.assertNotIn('Verified corrected transcription', text)
            self.assertEqual(log.read_bytes(), old_log)
            self.assertEqual(recognizer.call_count, 1)
            self.assertEqual(renderer.call_count, 1)

    def test_missing_published_decisions_stop_before_replacing_canonical_text(self):
        for name in ('manifest.json', 'corrections.jsonl'):
            for rerun in (False, True):
                with self.subTest(name=name, rerun=rerun), reviewed_ocr_fixture() as (root, source, relative, registry, ocr, renderer, recognizer):
                    if rerun: ocr.process_ocr(root, relative, source, registry)
                    state = root / '.editorlm/state/source-registry.json'
                    before = state.read_bytes()
                    p = registry['sources'][relative]['lastProcessed']
                    text = (root / p['parsedTextPath']).read_bytes()
                    (root / p['ocrManifestPath']).parent.joinpath(name).unlink()
                    with self.assertRaisesRegex(ValueError, 'review decisions are missing'):
                        ocr.process_ocr(root, relative, source, registry)
                    self.assertEqual(state.read_bytes(), before)
                    self.assertEqual((root / p['parsedTextPath']).read_bytes(), text)
                    self.assertEqual(recognizer.call_count, 1)

    def test_unpublished_review_decision_is_not_discarded_when_its_manifest_disappears(self):
        with reviewed_ocr_fixture(publish_review=False) as (root, source, relative, registry, ocr, renderer, recognizer):
            state = root / '.editorlm/state/source-registry.json'
            before = state.read_bytes()
            p = registry['sources'][relative]['lastProcessed']
            (root / p['ocrManifestPath']).unlink()
            with self.assertRaisesRegex(ValueError, 'review decisions are missing'):
                ocr.process_ocr(root, relative, source, registry)
            self.assertEqual(state.read_bytes(), before)
            self.assertEqual(recognizer.call_count, 1)

    def test_ocr_threshold_and_other_mandatory_reasons_have_one_python_authority(self):
        spec = importlib.util.spec_from_file_location('ocr_threshold', Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/ocr-source.py')
        ocr = importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
        for count, low_count, confidence, expected in ((100, 20, 69, False), (100, 21, 69, True),
                (100, 100, 70, False), (101, 20, 69, False), (101, 21, 69, True)):
            words = [{'text': 'word', 'confidence': confidence if i < low_count else 99} for i in range(count)]
            words += [{'text': '...', 'confidence': 0}] * 100
            quality, low = ocr.page_quality(words)
            self.assertEqual(quality['contentTokenCount'], count)
            self.assertEqual('low-confidence-rate' in ocr.text_anomalies('Readable text', quality, low), expected)
        quality, low = ocr.page_quality([])
        self.assertEqual(ocr.text_anomalies('', quality, low), ['empty-output'])
        self.assertEqual(ocr.text_anomalies('~~~@@@', quality, low), ['character-noise'])

    def test_scan_and_vector_proposals_do_not_block_coverage_but_real_gaps_do(self):
        with tempfile.TemporaryDirectory() as root:
            for commands in (b'q 560 0 0 730 20 30 cm /I Do Q', b'30 40 100 100 re S',
                             b'10 10 m 20 20 l 10 30 l h W n 30 40 100 100 re S'):
                source = fixture(root, commands)
                inventory = inventory_pdf(source)
                record = {'format': 'pdf', 'sourceSha256': inventory['sourceSha256'], 'lastProcessed': {
                    'sourceSha256': inventory['sourceSha256'], 'canonicalTextSha256': 'b'*64,
                    'locationMapSha256': 'c'*64, 'ocrReviewStatus': 'complete', 'ocrUnresolvedCount': 0}}
                coverage = extraction_coverage(source, record, {'pdfInventory': inventory})
                record['lastProcessed']['coverage'] = coverage
                rows = {row['id']: row for row in coverage['domains']}
                self.assertTrue(source_coverage_complete(record))
                self.assertEqual(rows['appearance']['status'], 'not_material')
                self.assertEqual(rows['attachments']['presence'], 'absent')
                self.assertEqual(len(rows['appearance'].get('reviewSuggestions', [])), int(b're S' in commands))
                limitations = rows['appearance'].get('scanDetectionLimits', [])
                self.assertEqual(len(limitations), int(b'/I Do' in commands))
                if limitations:
                    self.assertEqual(limitations[0]['sourceLocation'], 'page[1]')
                    self.assertEqual(limitations[0]['pageNumber'], 1)
                    self.assertIn('embedded selectable text is not visual verification', limitations[0]['note'])
                inventory['gaps'].append({'reason': 'annotations_uninterpreted', 'pageNumber': 1})
                record['lastProcessed']['coverage'] = extraction_coverage(source, record, {'pdfInventory': inventory})
                self.assertFalse(source_coverage_complete(record))

    def test_scan_geometry_including_crop_rotation_forms_and_text_overlay(self):
        with tempfile.TemporaryDirectory() as root:
            # Text-showing operators must not turn an OCR-overlay scan into a
            # mandatory appearance item. Rotation changes display, not coverage.
            for form in (False, True):
                source = fixture(root, b'q 560 0 0 730 20 30 cm /I Do Q BT (overlay) Tj ET', form, rotation=90)
                result = inventory_pdf(source)
                page = result['pages'][0]
                self.assertTrue(page['scanPage'])
                self.assertFalse(page['appearanceRequired'])
                self.assertEqual(page['appearanceStatus'], 'not_required')
                self.assertEqual(result['images'][0]['region'], [20, 30, 580, 760])

    def test_independent_image_and_additional_occurrence_require_review(self):
        with tempfile.TemporaryDirectory() as root:
            for commands in (b'q 100 0 0 100 20 30 cm /I Do Q',
                             b'q 560 0 0 730 20 30 cm /I Do Q q 50 0 0 50 30 40 cm /I Do Q'):
                page = inventory_pdf(fixture(root, commands))['pages'][0]
                self.assertTrue(page['appearanceRequired'])
                self.assertFalse(page['scanPage'])

    def test_clipping_and_actual_polygon_area_prevent_false_scan_exemption(self):
        with tempfile.TemporaryDirectory() as root:
            # A bounding box spanning the crop must not hide clipped content.
            commands = b'20 30 100 100 re W n q 560 0 0 730 20 30 cm /I Do Q'
            result = inventory_pdf(fixture(root, commands))
            self.assertFalse(result['pages'][0]['scanPage'])
            self.assertEqual(result['images'][0]['region'], [20, 30, 120, 130])
            # A diamond has the full bounding box but only half its area.
            commands = b'q 280 365 -280 365 300 30 cm /I Do Q'
            result = inventory_pdf(fixture(root, commands))
            self.assertFalse(result['pages'][0]['scanPage'])
            self.assertAlmostEqual(result['images'][0]['pageCoverage']['area'], .5)

    def test_scan_threshold_is_explicit_and_vectors_are_only_suggestions(self):
        with tempfile.TemporaryDirectory() as root:
            for extent, expected in ((95, True), (94, False)):
                command = f'q {extent} 0 0 100 0 0 cm /I Do Q'.encode()
                result = inventory_pdf(fixture(root, command, crop=(0, 0, 100, 100)))
                self.assertEqual(result['pages'][0]['scanPage'], expected)
            result = inventory_pdf(fixture(root, b'30 40 100 100 re S'))
            self.assertFalse(result['pages'][0]['appearanceRequired'])
            self.assertTrue(result['pages'][0]['vectorReviewSuggested'])
            self.assertNotIn('appearance_requires_visual_review', [gap['reason'] for gap in result['gaps']])


if __name__ == '__main__': unittest.main()
