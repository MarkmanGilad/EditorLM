"""Rejected preparations must not mutate a published or pending transcription."""
import json
import unittest
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch
from pdf_targeted_review_test import reviewed_ocr_fixture


def artifacts(root):
    return {str(path.relative_to(root)): path.read_bytes() for path in (root / '.editorlm').rglob('*') if path.is_file()}


class RoutePreservationTests(unittest.TestCase):
    def test_windows_staging_cleanup_does_not_mask_success_or_engine_failure(self):
        for engine_fails in (False, True):
            with self.subTest(engine_fails=engine_fails), reviewed_ocr_fixture() as (root, source, relative, registry, ocr, *_):
                original = source.read_bytes()
                output = root / '.editorlm/processed' / ('long-output-' + 'x' * 150) / ('y' * 80)
                output.parent.mkdir(parents=True, exist_ok=True)
                self.assertGreater(len(str(output)), 260)
                for suffix in ('.txt', '.tsv'):
                    output.with_suffix(suffix).write_text('previous bytes', encoding='utf-8')

                def invoke(command, tessdata, arguments, cwd):
                    self.assertEqual(Path(cwd).resolve().parent, (root / '.editorlm/tmp').resolve())
                    if engine_fails:
                        raise RuntimeError('Tesseract OCR failed: orientation unavailable')
                    for suffix in ('.txt', '.tsv'):
                        (Path(cwd) / ('output' + suffix)).write_text('recognized output', encoding='utf-8')
                    return subprocess.CompletedProcess(command, 0, 'recognized output', '')

                # tempfile passes extra cleanup options on recent Python patch releases.
                def denied(directory, onexc, **options):
                    self.assertIsNone(options.get('dir_fd'))
                    self.assertEqual(Path(directory).resolve().parent, (root / '.editorlm/tmp').resolve())
                    onexc(ocr.os.unlink, str(Path(directory) / 'input.png'), PermissionError('sharing violation'))

                with patch.object(ocr.sys, 'platform', 'win32'), patch.object(ocr, '_invoke_tesseract', side_effect=invoke), \
                        patch('tempfile._shutil.rmtree', side_effect=denied), \
                        patch('tempfile._os.unlink', side_effect=PermissionError('sharing violation')):
                    arguments = [str(source), str(output), '-l', 'eng']
                    if engine_fails:
                        with self.assertRaisesRegex(RuntimeError, '^Tesseract OCR failed: orientation unavailable$'):
                            ocr.run_tesseract(['unused'], root, arguments, root)
                    else:
                        self.assertEqual(ocr.run_tesseract(['unused'], root, arguments, root).returncode, 0)
                self.assertEqual(source.read_bytes(), original)
                for suffix in ('.txt', '.tsv'):
                    self.assertEqual(output.with_suffix(suffix).read_text(encoding='utf-8'),
                                     'previous bytes' if engine_fails else 'recognized output')

    def test_registered_metadata_is_not_mistaken_for_existing_canonical_text(self):
        with reviewed_ocr_fixture(publish_review=False) as (root, source, relative, registry, ocr, *_):
            record = registry['sources'][relative]
            record.pop('ocrPending', None)
            record['lastProcessed'] = dict(kind='metadata-recorded', sourceSha256=record['sourceSha256'], canonicalTextSha256=None)
            self.assertEqual(ocr.preflight_review_routes(root, relative, record, [(1, '')], set(), set()), {})

    def test_selectable_exception_after_real_extraction_without_ocr_manifest(self):
        commands = b'BT /F1 12 Tf 40 100 Td (Unchanged native evidence has enough text to preserve its source provenance.) Tj ET'
        with reviewed_ocr_fixture(commands=commands, low_words=0, publish_review=False) as (root, source, relative, registry, ocr, *_):
            # Fresh registration, then invoke the real native extractor. No OCR
            # pointer or cached runtime is used to establish the allowed route.
            from source_state import create_source_lifecycle, empty_source_registry
            record = dict(create_source_lifecycle(ocr.file_fingerprint(source)), sourceSha256=ocr.file_fingerprint(source), format='pdf')
            state = root / '.editorlm/state/source-registry.json'
            state.write_text(json.dumps(dict(empty_source_registry(), sources={relative: record})))
            extractor = Path(ocr.__file__).with_name('extract-source.py')
            subprocess.run([sys.executable, '-B', str(extractor), '--project-root', str(root), '--source', relative], check=True, capture_output=True)
            registry = json.loads(state.read_text())
            self.assertNotIn('ocrManifestPath', registry['sources'][relative]['lastProcessed'])
            ocr.process_ocr(root, relative, source, registry, agent_vision_pages={1})
            p = registry['sources'][relative]['lastProcessed']
            entry = json.loads((root / p['locationMapPath']).read_text())['entries'][0]
            self.assertEqual(entry['kind'], 'pdf-selectable')
            self.assertEqual(entry['visualReviewStatus'], 'pending')

    def test_mismatched_native_canonical_text_and_corrupt_identity_fail_before_writes(self):
        commands = b'BT /F1 12 Tf 40 100 Td (Unchanged native evidence has enough text to preserve its source provenance.) Tj ET'
        for change in ('text', 'binding', 'baseline'):
            with self.subTest(change=change), reviewed_ocr_fixture(commands=commands, low_words=0,
                    publish_review=False) as (root, source, relative, registry, ocr, *_):
                p = registry['sources'][relative]['lastProcessed']
                if change == 'text':
                    (root / p['parsedTextPath']).write_text('Altered native text')
                else:
                    manifest_path = root / p['ocrManifestPath']
                    manifest = json.loads(manifest_path.read_text())
                    if change == 'binding': manifest['sourceBinding']['versionId'] = 'v999'
                    else:
                        manifest['pages'][0]['nativeTextBaseline'] = {'kind': 'pdf-selectable', 'sha256': 'invalid'}
                    manifest_path.write_text(json.dumps(manifest))
                before = artifacts(root)
                with self.assertRaises(ocr.SourceReviewRouteConflict):
                    ocr.process_ocr(root, relative, source, registry, **({} if change == 'baseline' else {'agent_vision_pages': {1}}))
                self.assertEqual(artifacts(root), before)

    def test_ocr_to_vision_rejected_for_pending_corrected_confirmed_and_unresolved(self):
        for status, publish in (('corrected', True), ('confirmed', True), ('unresolved', True), ('corrected', False)):
            for selection in ({'agent_vision': True}, {'agent_vision_pages': {1}}):
                with self.subTest(status=status, publish=publish, selection=selection), reviewed_ocr_fixture(
                        status=status, publish_review=publish) as (root, source, relative, registry, ocr, renderer, recognizer):
                    before = artifacts(root)
                    with patch.object(ocr, 'verify_runtime', side_effect=AssertionError('Preflight must precede runtime')):
                        with self.assertRaises(ocr.SourceReviewRouteConflict):
                            ocr.process_ocr(root, relative, source, registry, **selection)
                    self.assertEqual(artifacts(root), before)
                    self.assertEqual(recognizer.call_count, 1)
                    self.assertEqual(renderer.call_count, 1)

    def test_malformed_metadata_containers_return_route_diagnostic_before_writes(self):
        commands = b'BT /F1 12 Tf 40 100 Td (Unchanged native evidence has enough text to preserve its source provenance.) Tj ET'
        cases = ('manifest-root', 'manifest-pages', 'manifest-page', 'queue-root',
                 'queue-items', 'queue-item', 'queue-id', 'map-root', 'map-entries', 'map-entry')
        for case in cases:
            with self.subTest(case=case), reviewed_ocr_fixture(commands=commands, low_words=0,
                    publish_review=False) as (root, source, relative, registry, ocr, *_):
                p = registry['sources'][relative]['lastProcessed']
                manifest_path = root / p['ocrManifestPath']
                if case.startswith('manifest'):
                    path = manifest_path
                    data = json.loads(path.read_text())
                    if case == 'manifest-root': data = []
                    elif case == 'manifest-pages': data['pages'] = {'1': data['pages'][0]}
                    else: data['pages'] = ['not a page object']
                elif case.startswith('queue'):
                    path = manifest_path.parent / 'review-queue.json'
                    data = json.loads(path.read_text())
                    if case == 'queue-root': data = []
                    elif case == 'queue-items': data['items'] = {}
                    elif case == 'queue-item': data['items'] = ['not an item object']
                    else: data['items'] = [{'id': 1}]
                else:
                    path = root / p['locationMapPath']
                    data = json.loads(path.read_text())
                    if case == 'map-root': data = []
                    elif case == 'map-entries': data['entries'] = {}
                    else: data['entries'] = ['not an entry object']
                path.write_text(json.dumps(data))
                if case.startswith('map'):
                    p['locationMapSha256'] = ocr.file_fingerprint(path)
                before = artifacts(root)
                with patch.object(ocr, 'verify_runtime', side_effect=AssertionError('Preflight must precede runtime')):
                    with self.assertRaises(ocr.SourceReviewRouteConflict):
                        ocr.process_ocr(root, relative, source, registry, agent_vision_pages={1})
                self.assertEqual(artifacts(root), before)

    def test_empty_ocr_already_queued_cannot_be_replaced(self):
        with reviewed_ocr_fixture(publish_review=False) as (root, source, relative, registry, ocr, *_):
            record = registry['sources'][relative]
            path = root / record['lastProcessed']['ocrManifestPath']
            manifest = json.loads(path.read_text())
            page = manifest['pages'][0]; raw = root / page['rawTextPath']; raw.write_text('')
            page['artifactHashes']['rawTextPath'] = ocr.file_fingerprint(raw)
            page['ocrReviewReasons'] = ['empty-output']; path.write_text(json.dumps(manifest))
            before = artifacts(root)
            with self.assertRaises(ocr.SourceReviewRouteConflict):
                ocr.process_ocr(root, relative, source, registry, agent_vision=True)
            self.assertEqual(artifacts(root), before)

    def test_vision_to_ocr_and_unselected_page_changes_rejected(self):
        for selection in ({}, {'agent_vision_pages': {2}}):
            with self.subTest(selection=selection), reviewed_ocr_fixture(publish_review=False,
                    initial_vision_pages={1}, page_count=2) as (root, source, relative, registry, ocr, *_):
                before = artifacts(root)
                with self.assertRaises(ocr.SourceReviewRouteConflict):
                    ocr.process_ocr(root, relative, source, registry, **selection)
                self.assertEqual(artifacts(root), before)

    def test_empty_undecided_vision_can_return_to_ocr(self):
        for selection, modes in (({}, ['ocr', 'ocr']), ({'agent_vision_pages': {2}}, ['ocr', 'agent-vision'])):
            with self.subTest(selection=selection), reviewed_ocr_fixture(publish_review=False, low_words=0,
                    initial_vision_pages={1, 2}, page_count=2) as (root, source, relative, registry, ocr, _, recognizer):
                old = artifacts(root)
                old_path = registry['sources'][relative]['lastProcessed']['ocrManifestPath']
                ocr.process_ocr(root, relative, source, registry, **selection)
                p = registry['sources'][relative]['lastProcessed']
                manifest = json.loads((root / p['ocrManifestPath']).read_text())
                self.assertEqual([page['mode'] for page in manifest['pages']], modes)
                self.assertEqual(manifest['previousManifestPath'], old_path)
                self.assertEqual(recognizer.call_count, modes.count('ocr'))
                self.assertIn('Original machine transcription', (root / p['parsedTextPath']).read_text())
                # Existing retained OCR artifacts are immutable, not re-used as a blank result.
                for name, content in old.items():
                    if '/ocr/' in name: self.assertEqual((root / name).read_bytes(), content)

    def test_empty_vision_exception_rejects_protected_or_unverifiable_evidence(self):
        for change in ('raw-text', 'missing-raw', 'raw-hash', 'baseline', 'decision', 'missing-decisions',
                       'canonical-text', 'map-hash', 'unselected-protected'):
            with self.subTest(change=change), reviewed_ocr_fixture(publish_review=False, low_words=0,
                    initial_vision_pages={1, 2}, page_count=2) as (root, source, relative, registry, ocr, *_):
                p = registry['sources'][relative]['lastProcessed']
                path = root / p['ocrManifestPath']
                manifest = json.loads(path.read_text())
                page = manifest['pages'][1 if change == 'unselected-protected' else 0]
                raw = root / page['rawTextPath']
                if change in ('raw-text', 'unselected-protected'):
                    raw.write_text('Retained transcription')
                    page['artifactHashes']['rawTextPath'] = ocr.file_fingerprint(raw)
                elif change == 'missing-raw': raw.unlink()
                elif change == 'raw-hash': page['artifactHashes']['rawTextPath'] = 'invalid'
                elif change == 'baseline': page['nativeTextBaseline'] = {'kind': 'pdf-selectable', 'sha256': 'invalid'}
                elif change == 'decision':
                    (path.parent / 'corrections.jsonl').write_text(json.dumps(dict(sourceBinding=manifest['sourceBinding'],
                        itemId='page-0001', status='unresolved', note='Unreadable without further evidence.')) + '\n')
                elif change == 'missing-decisions': (path.parent / 'corrections.jsonl').unlink()
                else:
                    mapping_path = root / p['locationMapPath']
                    mapping = json.loads(mapping_path.read_text())
                    if change == 'canonical-text':
                        text_path = root / p['parsedTextPath']
                        text = text_path.read_text().splitlines()
                        text[mapping['entries'][0]['parsedTextLineStart'] - 1] = 'Protected published transcription'
                        text_path.write_text('\n'.join(text) + '\n')
                        p['canonicalTextSha256'] = ocr.file_fingerprint(text_path)
                        mapping['canonicalTextSha256'] = p['canonicalTextSha256']
                        mapping_path.write_text(json.dumps(mapping))
                        p['locationMapSha256'] = ocr.file_fingerprint(mapping_path)
                    else: p['locationMapSha256'] = 'invalid'
                path.write_text(json.dumps(manifest))
                before = artifacts(root)
                with patch.object(ocr, 'verify_runtime', side_effect=AssertionError('Must reject before runtime')):
                    with self.assertRaises(ocr.SourceReviewRouteConflict):
                        ocr.process_ocr(root, relative, source, registry)
                self.assertEqual(artifacts(root), before)

    def test_native_text_exception_preserves_provenance_pending_and_same_mode_rerun(self):
        commands = b'BT /F1 12 Tf 40 100 Td (This is a complete native selectable text baseline with sufficient readable content.) Tj ET'
        with reviewed_ocr_fixture(commands=commands, low_words=0, publish_review=False) as (root, source, relative, registry, ocr, *_):
            original = (root / registry['sources'][relative]['lastProcessed']['parsedTextPath']).read_text()
            for _ in range(2):
                ocr.process_ocr(root, relative, source, registry, agent_vision_pages={1})
                p = registry['sources'][relative]['lastProcessed']
                self.assertEqual((root / p['parsedTextPath']).read_text(), original)
                mapping = json.loads((root / p['locationMapPath']).read_text())
                self.assertEqual(mapping['entries'][0]['kind'], 'pdf-selectable')
                self.assertEqual(mapping['entries'][0]['visualReviewStatus'], 'pending')
                self.assertEqual(p['ocrReviewPendingCount'], 1)
            manifest = json.loads((root / p['ocrManifestPath']).read_text())
            log = (root / p['ocrManifestPath']).parent / 'corrections.jsonl'
            log.write_text(json.dumps(dict(sourceBinding=manifest['sourceBinding'], itemId='page-0001',
                status='corrected', reviewedText='New complete transcription.', textOrigin='original_verified')) + '\n')
            ocr.complete_review(root, relative, source, registry)
            self.assertIn('New complete transcription.', (root / registry['sources'][relative]['lastProcessed']['parsedTextPath']).read_text())


if __name__ == '__main__': unittest.main()
