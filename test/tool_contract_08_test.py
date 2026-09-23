"""Publication and re-preparation retain exact superseding OCR evidence."""
import hashlib
import json
import unittest
import subprocess
import sys
from pathlib import Path
from pdf_targeted_review_test import reviewed_ocr_fixture


class ToolContractTests(unittest.TestCase):
    def test_republication_and_preparation_retain_complete_utf8_chain(self):
        with reviewed_ocr_fixture(status='confirmed') as (root, source, relative, registry, ocr, *_):
            old_manifest = root / registry['sources'][relative]['lastProcessed']['ocrManifestPath']
            log = old_manifest.parent / 'corrections.jsonl'
            first = log.read_bytes().rstrip(b'\r\n')
            log.write_bytes(first + b'\r\n')
            binding = ocr.source_content_binding(registry['sources'][relative])
            latest = hashlib.sha256(first).hexdigest()
            for text in ['תיקון ראשון', 'תיקון שני מלא']:
                row = dict(sourceBinding=binding, itemId='page-0001', status='corrected', reviewedText=text,
                           note='Original OCR had a material error', supersedes=latest)
                raw = json.dumps(row, ensure_ascii=False, separators=(', ', ': ')).encode('utf-8')
                with log.open('ab') as handle: handle.write(raw + b'\n')
                latest = hashlib.sha256(raw).hexdigest()
                ocr.complete_review(root, relative, source, registry)
                p = registry['sources'][relative]['lastProcessed']
                self.assertIn(text, (root / p['parsedTextPath']).read_text(encoding='utf-8'))
            saved = log.read_bytes()
            self.assertEqual(ocr.read_corrections(log)['page-0001']['decisionHash'], latest)
            ocr.process_ocr(root, relative, source, registry)
            new_manifest = root / registry['sources'][relative]['lastProcessed']['ocrManifestPath']
            self.assertNotEqual(new_manifest, old_manifest)
            self.assertEqual(log.read_bytes(), saved)
            retained = new_manifest.parent / 'corrections.jsonl'
            self.assertEqual(retained.read_bytes(), saved)
            self.assertEqual(ocr.read_corrections(retained)['page-0001']['decisionHash'], latest)
            ocr.complete_review(root, relative, source, registry)
            p = registry['sources'][relative]['lastProcessed']
            self.assertIn('תיקון שני מלא', (root / p['parsedTextPath']).read_text(encoding='utf-8'))
            report = next((root / '.editorlm/processed').glob('*/OCR_REVIEW.md')).read_text(encoding='utf-8')
            self.assertIn('Replaced decisions', report)

    def test_agent_initiated_page_after_completion_is_published_without_queue_changes(self):
        with reviewed_ocr_fixture(low_words=0) as (root, source, relative, registry, ocr, *_):
            p = registry['sources'][relative]['lastProcessed']
            manifest = root / p['ocrManifestPath']
            queue = manifest.parent / 'review-queue.json'
            before = queue.read_bytes()
            row = dict(sourceBinding=ocr.source_content_binding(registry['sources'][relative]), itemId='page-0001',
                       status='corrected', reviewedText='Complete replacement', note='Missing OCR word', agentInitiated=True)
            (manifest.parent / 'corrections.jsonl').write_text(json.dumps(row) + '\n', encoding='utf-8')
            ocr.complete_review(root, relative, source, registry)
            p = registry['sources'][relative]['lastProcessed']
            self.assertEqual(queue.read_bytes(), before)
            self.assertEqual(p['ocrRequiredReviewCount'], 0)
            entry = json.loads((root / p['locationMapPath']).read_text())['entries'][0]
            self.assertEqual(entry['kind'], 'ocr-reviewed-corrected')
            self.assertTrue(entry['agentInitiated'])

    def test_python_completion_precondition_does_not_mutate_state(self):
        with reviewed_ocr_fixture(publish_review=False, page_count=2) as (root, source, relative, registry, ocr, *_):
            state = root / '.editorlm/state/source-registry.json'
            before = state.read_bytes()
            with self.assertRaises(ocr.OcrReviewIncomplete) as caught:
                ocr.complete_review(root, relative, source, registry)
            self.assertEqual(caught.exception.code, 'ocr_review_incomplete')
            self.assertIn('page-0002', str(caught.exception))
            self.assertEqual(state.read_bytes(), before)
            log = root / '.editorlm/state/processing-log.jsonl'
            log_before = log.read_bytes()
            result = subprocess.run([sys.executable, '-B', str(Path(ocr.__file__).resolve()), '--project-root', str(root), '--source', relative, '--complete-review'], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('EDITORLM_DIAGNOSTIC ocr_review_incomplete', result.stderr)
            self.assertEqual(state.read_bytes(), before)
            self.assertEqual(log.read_bytes(), log_before)


if __name__ == '__main__':
    unittest.main()
