"""Budget exhaustion preserves text and distinguishes unknown from absent."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from pypdf import PdfWriter

from pdf_targeted_review_test import fixture, reviewed_ocr_fixture
from pdf_source import inventory_pdf
from pdf_inventory import bounded_inventory_pdf
from pdf_inventory_contract import valid_pdf_inventory
from source_coverage import extraction_coverage

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'


class PdfBudgetTests(unittest.TestCase):
    def test_completed_worker_wins_memory_and_deadline_exit_races(self):
        import pdf_inventory
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'q Q')
            for failure in ('memory', 'memory_read', 'deadline'):
                with self.subTest(failure=failure):
                    children = []
                    popen, monotonic = subprocess.Popen, time.monotonic
                    def launch(*args, **kwargs):
                        child = popen(*args, **kwargs); children.append(child); return child
                    def memory(child):
                        child.wait(timeout=10)
                        self.assertEqual(child.returncode, 0)
                        if failure == 'memory_read': raise ValueError('Process memory vanished')
                        return pdf_inventory.MEMORY_BYTES + 1
                    ticks = 0
                    def clock():
                        nonlocal ticks
                        ticks += 1
                        if failure == 'deadline' and ticks > 1:
                            children[0].wait(timeout=10)
                            return monotonic() + 20
                        return monotonic()
                    with patch.object(pdf_inventory.subprocess, 'Popen', side_effect=launch), patch.object(pdf_inventory, '_memory_bytes', side_effect=memory), patch.object(pdf_inventory.time, 'monotonic', side_effect=clock):
                        result = bounded_inventory_pdf(source)
                    self.assertTrue(result['scanComplete'])
                    self.assertEqual(result['scanStatus'], 'complete')
                    self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))

    def test_invalid_worker_output_keeps_verified_checkpoint_and_publishes_ocr(self):
        popen = subprocess.Popen
        code = '\n'.join([
            'import sys,runpy,copy', f'sys.path.insert(0, {str(TOOLS)!r})', 'import pdf_source',
            'original=pdf_source.inventory_pdf', 'def corrupt(*args, **kwargs):',
            '    callback=kwargs["checkpoint"]', '    def checkpoint(value, active):',
            '        if value["scanComplete"]:',
            '            value=copy.deepcopy(value);value["pages"][0]["elementId"]="invalid"',
            '        callback(value,active)', '    kwargs["checkpoint"]=checkpoint',
            '    return original(*args, **kwargs)', 'pdf_source.inventory_pdf=corrupt',
            'sys.argv=sys.argv[1:]', 'runpy.run_path(sys.argv[0], run_name="__main__")',
        ])
        def launch(args, **kwargs):
            return popen([args[0], '-B', '-c', code, *args[2:]], **kwargs)
        with patch('pdf_inventory.subprocess.Popen', side_effect=launch), reviewed_ocr_fixture(independent_image=True) as (root, source, relative, registry, ocr, _, recognizer):
            p = registry['sources'][relative]['lastProcessed']
            mapping = json.loads((root / p['locationMapPath']).read_text())
            result = mapping['pdfInventory']
            self.assertFalse(result['scanComplete'])
            self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))
            self.assertTrue(result['pages'][0]['appearanceRequired'])
            self.assertTrue(any(g['reason'] == 'inventory_worker_error' for g in result['gaps']))
            self.assertIn('Verified corrected transcription', (root / p['parsedTextPath']).read_text())
            self.assertEqual(recognizer.call_count, 1)

    def test_partial_scan_candidate_has_no_new_agent_obligation(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'q 560 0 0 730 20 30 cm /I Do Q ' + b'0 0 m 10 10 l S '*20)
            partial = inventory_pdf(source, operation_limit=8)
            page = partial['pages'][0]
            self.assertFalse(page['scanPage'])
            self.assertFalse(page['appearanceRequired'])
            self.assertEqual(partial['images'][0]['role'], 'page_scan_candidate')
            self.assertIn('scanCandidateEvidence', page)
            self.assertTrue(valid_pdf_inventory(partial, partial['sourceSha256']))
            full = inventory_pdf(source, previous=partial)
            self.assertTrue(full['pages'][0]['scanPage'])
            self.assertFalse(full['pages'][0]['appearanceRequired'])
            # A later independent raster invalidates the candidate, opening its
            # normal obligation without retroactively asserting a full scan.
            source = fixture(directory, b'q 560 0 0 730 20 30 cm /I Do Q ' + b'0 0 m 10 10 l S '*20 + b'q 100 0 0 100 20 30 cm /I Do Q')
            partial = inventory_pdf(source, operation_limit=8)
            full = inventory_pdf(source, previous=partial)
            self.assertFalse(partial['pages'][0]['appearanceRequired'])
            self.assertTrue(full['pages'][0]['appearanceRequired'])

    def test_real_document_over_200k_operations_completes_across_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'0 0 m\n' * 80000 + b'S')
            writer = PdfWriter(clone_from=source)
            for _ in range(2): writer.add_page(writer.pages[0])
            writer.write(source); writer.close()
            before = source.read_bytes()
            result = inventory_pdf(source, seconds=60, page_seconds=30)
            self.assertEqual(result['operationsSeen'], 240003)
            self.assertTrue(result['scanComplete'])
            self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))
            self.assertEqual(source.read_bytes(), before)

    def test_partial_page_preserves_images_attachments_and_continues_next_page(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'q 100 0 0 100 20 30 cm /I Do Q ' + b'0 0 m\n' * 10)
            writer = PdfWriter(clone_from=source)
            writer.add_blank_page(width=600, height=800)
            writer.add_attachment('retained.txt', b'attachment payload')
            writer.write(source); writer.close()
            result = inventory_pdf(source, operation_limit=5)
            self.assertEqual([p['scanStatus'] for p in result['pages']], ['partial', 'complete'])
            self.assertEqual(result['pages'][0]['appearanceBasis'], 'inventory_incomplete')
            self.assertTrue(result['pages'][0]['appearanceRequired'])
            self.assertFalse(result['pages'][0]['scanPage'])
            self.assertEqual(result['pages'][0]['vectorPresence'], 'unknown')
            self.assertEqual(len(result['attachments']['items']), 1)
            self.assertTrue(result['attachments']['scanComplete'])
            self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))
            gap = next(g for g in result['gaps'] if g['reason'] == 'inventory_resource_limit')
            self.assertEqual((gap['pageNumber'], gap['pageOperationsSeen'], gap['operationLimit']), (1, 6, 5))
            record = dict(format='pdf', sourceSha256=result['sourceSha256'], lastProcessed={'canonicalTextSha256': None})
            coverage = extraction_coverage(source, record, dict(pdfInventory=result, pageCount=2, entries=[]))
            ids = {d['id'] for d in coverage['domains']}
            self.assertIn('pdf-inventory-incomplete', ids)
            self.assertNotIn('pdf-uninterpreted-content', ids)

    def test_no_remaining_time_returns_unknown_pages_and_retains_attachment_scan(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'q Q')
            result = bounded_inventory_pdf(source, seconds=0)
            self.assertEqual(result['scanStatus'], 'not_started')
            self.assertEqual(result['pages'][0]['vectorPresence'], 'unknown')
            self.assertTrue(result['attachments']['scanComplete'])
            self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))

    def test_external_watchdog_interrupts_eager_decode_with_a_valid_checkpoint(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'q Q')
            popen = subprocess.Popen
            children = []
            code = "\n".join([
                'import sys,time,runpy', f'sys.path.insert(0, {str(TOOLS)!r})', 'import pdf_source',
                'original=pdf_source.ContentStream', 'def delayed(*args, **kwargs):',
                '    time.sleep(20)', '    return original(*args, **kwargs)',
                'pdf_source.ContentStream=delayed', 'sys.argv=sys.argv[1:]',
                'runpy.run_path(sys.argv[0], run_name="__main__")',
            ])
            def launch(args, **kwargs):
                child = popen([args[0], '-B', '-c', code, *args[2:]], **kwargs)
                children.append(child)
                return child
            began = time.monotonic()
            with patch('pdf_inventory.subprocess.Popen', side_effect=launch):
                result = bounded_inventory_pdf(source, seconds=1)
            self.assertLess(time.monotonic() - began, 8)
            self.assertIsNotNone(children[0].poll())
            self.assertEqual(result['pages'][0]['scanStatus'], 'partial')
            self.assertTrue(result['attachments']['scanComplete'])
            self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))
            self.assertEqual(result['gaps'][-1]['phase'], 'content_decode')
            self.assertEqual(result['gaps'][-1]['operationsSeen'], 0)

    def test_stuck_first_page_does_not_prevent_later_pages_from_being_inventoried(self):
        with tempfile.TemporaryDirectory() as directory:
            source = fixture(directory, b'q Q')
            writer = PdfWriter(clone_from=source)
            writer.add_blank_page(width=600, height=800)
            writer.write(source); writer.close()
            popen = subprocess.Popen
            children = []
            code = '\n'.join([
                'import sys,time,runpy', f'sys.path.insert(0, {str(TOOLS)!r})', 'import pdf_source',
                'original=pdf_source.ContentStream', 'def delayed(stream, *args, **kwargs):',
                '    if stream is not None: time.sleep(20)',
                '    return original(stream, *args, **kwargs)',
                'pdf_source.ContentStream=delayed', 'sys.argv=sys.argv[1:]',
                'runpy.run_path(sys.argv[0], run_name="__main__")',
            ])
            def launch(args, **kwargs):
                child = popen([args[0], '-B', '-c', code, *args[2:]], **kwargs)
                children.append(child)
                return child
            began = time.monotonic()
            with patch('pdf_inventory.subprocess.Popen', side_effect=launch):
                result = bounded_inventory_pdf(source, seconds=8)
            self.assertLess(time.monotonic() - began, 12)
            self.assertGreaterEqual(len(children), 2)
            self.assertTrue(all(child.poll() is not None for child in children))
            self.assertEqual(result['resourceUsage']['timeLimitSeconds'], 8)
            self.assertGreater(result['resourceUsage']['elapsedSeconds'], 3)
            self.assertEqual([p['scanStatus'] for p in result['pages']], ['partial', 'complete'])
            self.assertTrue(valid_pdf_inventory(result, result['sourceSha256']))
            self.assertTrue(any(g.get('limitKind') == 'page_time' and g['pageNumber'] == 1 for g in result['gaps']))

    def test_ocr_publishes_partial_and_continuation_changes_only_inventory(self):
        with patch('pdf_source.MAX_OPERATIONS', 2), reviewed_ocr_fixture() as (root, source, relative, registry, ocr, renderer, recognizer):
            state_path = root / '.editorlm/state/source-registry.json'
            record = registry['sources'][relative]
            p = record['lastProcessed']
            old_map = json.loads((root / p['locationMapPath']).read_text())
            self.assertFalse(old_map['pdfInventory']['scanComplete'])
            old_text = (root / p['parsedTextPath']).read_bytes()
            self.assertIn(b'Verified corrected transcription', old_text)
            old_revision = record['versions'][record['currentVersion']]['canonicalRevision']
            record['versions'][record['currentVersion']]['domains']['embedding']['status'] = 'finished'
            state_path.write_text(json.dumps(registry), encoding='utf-8')
            spec = importlib.util.spec_from_file_location('inventory_job', TOOLS / 'pdf-inventory-job.py')
            job = importlib.util.module_from_spec(spec); spec.loader.exec_module(job)
            self.assertTrue(job.continue_inventory(root, relative))
            after = json.loads(state_path.read_text())['sources'][relative]
            mapping = json.loads((root / after['lastProcessed']['locationMapPath']).read_text())
            self.assertTrue(mapping['pdfInventory']['scanComplete'])
            self.assertEqual(mapping['entries'], old_map['entries'])
            self.assertEqual(after['lastProcessed']['parsedTextPath'], p['parsedTextPath'])
            self.assertEqual((root / after['lastProcessed']['parsedTextPath']).read_bytes(), old_text)
            self.assertEqual(after['versions'][after['currentVersion']]['canonicalRevision'], old_revision)
            self.assertEqual(after['versions'][after['currentVersion']]['domains']['embedding']['status'], 'finished')
            self.assertEqual(recognizer.call_count, 1)
            self.assertEqual(renderer.call_count, 1)
            with patch.object(job, 'bounded_inventory_pdf', side_effect=AssertionError('No repeated work')):
                self.assertFalse(job.continue_inventory(root, relative))

    def test_partial_publication_preserves_approved_description_and_new_findings_reopen_review(self):
        with patch('pdf_source.MAX_OPERATIONS', 2), reviewed_ocr_fixture(independent_image=True) as (root, source, relative, registry, ocr, _, recognizer):
            from registry_state import save_registry_state
            p = registry['sources'][relative]['lastProcessed']
            mapping_path = root / p['locationMapPath']; text_path = root / p['parsedTextPath']
            mapping = json.loads(mapping_path.read_text())
            page = mapping['pdfInventory']['pages'][0]
            description = 'Previously approved diagram description.'
            lines = text_path.read_text().removesuffix('\n').split('\n')
            lines.append(''); start = len(lines) + 1; lines.append(description)
            mapping['entries'].append(dict(kind='pdf-appearance-review', elementId=page['elementId'], pageNumber=1,
                sourceLocation='page[1]', textOrigin='visual_description', parsedTextLineStart=start, parsedTextLineEnd=len(lines)))
            mapping['pdfAppearanceReviews'] = {page['elementId']: dict(sourceSha256=p['sourceSha256'], elementId=page['elementId'],
                pageNumber=1, status='reviewed', note='Reviewed synthetic page', basis='Entire original page inspected',
                reviewScope='whole_physical_page', text=description, textOrigin='visual_description')}
            text_path.write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
            mapping_path.write_text(json.dumps(mapping), encoding='utf-8')
            save_registry_state(root, registry, dict(at=ocr.utc_now(), relativePath=relative, operation='fixture-review', outcome='processed'))
            original = text_path.read_bytes()
            ocr.process_ocr(root, relative, source, registry)
            current = registry['sources'][relative]['lastProcessed']
            self.assertEqual((root / current['parsedTextPath']).read_bytes(), original)
            self.assertEqual(recognizer.call_count, 1)
            spec = importlib.util.spec_from_file_location('inventory_job', TOOLS / 'pdf-inventory-job.py')
            job = importlib.util.module_from_spec(spec); spec.loader.exec_module(job)
            self.assertTrue(job.continue_inventory(root, relative))
            after = json.loads((root / '.editorlm/state/source-registry.json').read_text())['sources'][relative]['lastProcessed']
            final = json.loads((root / after['locationMapPath']).read_text())
            self.assertEqual((root / after['parsedTextPath']).read_bytes(), original)
            self.assertTrue(final['pdfInventory']['pages'][0]['reviewNeedsRefresh'])
            self.assertEqual(after['visualCoverage']['pendingCount'], 1)
            self.assertEqual(final['pdfAppearanceReviews'][page['elementId']]['text'], description)

    def test_exhausted_continuation_keeps_pending_ocr_and_is_not_repeated(self):
        with patch('pdf_source.MAX_OPERATIONS', 2), reviewed_ocr_fixture(publish_review=False) as (root, source, relative, registry, _, *_):
            before = registry['sources'][relative]['ocrPending']
            spec = importlib.util.spec_from_file_location('inventory_job', TOOLS / 'pdf-inventory-job.py')
            job = importlib.util.module_from_spec(spec); spec.loader.exec_module(job)
            run = job.bounded_inventory_pdf
            with patch.object(job, 'bounded_inventory_pdf', side_effect=lambda source, **kwargs: run(source, **{**kwargs, 'operation_limit': 2})):
                self.assertTrue(job.continue_inventory(root, relative))
            after = json.loads((root / '.editorlm/state/source-registry.json').read_text())['sources'][relative]
            self.assertEqual(after['ocrPending'], before)
            self.assertFalse(after['lastProcessed']['visualCoverage']['inventoryScanComplete'])
            with patch.object(job, 'bounded_inventory_pdf', side_effect=AssertionError('Do not repeat the same budget')):
                self.assertFalse(job.continue_inventory(root, relative))

    def test_native_reextraction_cannot_replace_existing_corrected_ocr(self):
        with reviewed_ocr_fixture() as (root, source, relative, registry, ocr, *_):
            before = (root / '.editorlm/state/source-registry.json').read_bytes()
            result = subprocess.run([sys.executable, '-B', str(TOOLS / 'extract-source.py'), '--project-root', str(root), '--source', relative],
                capture_output=True, text=True, check=True)
            self.assertIn('Current OCR transcription and decisions retained', result.stdout)
            self.assertEqual((root / '.editorlm/state/source-registry.json').read_bytes(), before)

    def test_native_reextraction_keeps_valid_v3_ocr_and_refuses_damaged_evidence(self):
        import hashlib
        with reviewed_ocr_fixture() as (root, source, relative, registry, ocr, *_):
            state_path = root / '.editorlm/state/source-registry.json'
            p = registry['sources'][relative]['lastProcessed']
            text_path, map_path = root / p['parsedTextPath'], root / p['locationMapPath']
            original_text = text_path.read_bytes()
            mapping = json.loads(map_path.read_text())
            mapping['pdfInventory']['inventoryVersion'] = 3
            map_path.write_text(json.dumps(mapping), encoding='utf-8')
            p['locationMapSha256'] = hashlib.sha256(map_path.read_bytes()).hexdigest()
            p['pdfInventoryVersion'] = 3
            p['visualCoverage']['locationMapSha256'] = p['locationMapSha256']
            state_path.write_text(json.dumps(registry), encoding='utf-8')
            command = [sys.executable, '-B', str(TOOLS / 'extract-source.py'), '--project-root', str(root), '--source', relative]
            valid = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(valid.returncode, 0, valid.stderr)
            map_path.write_text('{}', encoding='utf-8')
            invalid = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(invalid.returncode, 0)
            after = json.loads(state_path.read_text())['sources'][relative]['lastProcessed']
            self.assertEqual(after['parsedTextPath'], p['parsedTextPath'])
            self.assertEqual(text_path.read_bytes(), original_text)

    def test_attachment_timeout_gets_a_larger_continuation_even_with_complete_pages(self):
        popen = subprocess.Popen
        code = '\n'.join([
            'import sys,runpy', f'sys.path.insert(0, {str(TOOLS)!r})', 'import pdf_source',
            'original=pdf_source.attachment_inventory', 'def constrained(*args, **kwargs):',
            '    if kwargs.get("seconds",1)==1: kwargs["seconds"]=-1',
            '    return original(*args,**kwargs)', 'pdf_source.attachment_inventory=constrained',
            'sys.argv=sys.argv[1:]', 'runpy.run_path(sys.argv[0],run_name="__main__")',
        ])
        def launch(args, **kwargs):
            return popen([args[0], '-B', '-c', code, *args[2:]], **kwargs)
        with patch('pdf_inventory.subprocess.Popen', side_effect=launch), reviewed_ocr_fixture() as (root, source, relative, registry, ocr, _, recognizer):
            p = registry['sources'][relative]['lastProcessed']
            mapping = json.loads((root / p['locationMapPath']).read_text())
            self.assertTrue(mapping['pdfInventory']['scanComplete'])
            self.assertFalse(mapping['pdfInventory']['attachments']['scanComplete'])
            spec = importlib.util.spec_from_file_location('inventory_job', TOOLS / 'pdf-inventory-job.py')
            job = importlib.util.module_from_spec(spec); spec.loader.exec_module(job)
            self.assertTrue(job.continue_inventory(root, relative))
            after = json.loads((root / '.editorlm/state/source-registry.json').read_text())['sources'][relative]['lastProcessed']
            full = json.loads((root / after['locationMapPath']).read_text())['pdfInventory']
            self.assertTrue(full['attachments']['scanComplete'])
            self.assertFalse(any(g['reason'] == 'attachment_scan_time_limit' for g in full['gaps']))
            self.assertEqual(after['canonicalTextSha256'], p['canonicalTextSha256'])
            self.assertEqual(recognizer.call_count, 1)
            with tempfile.TemporaryDirectory() as directory:
                probe = fixture(directory, b'q Q q Q')
                writer = PdfWriter(clone_from=probe)
                writer.add_attachment('known.txt', b'known evidence')
                writer.write(probe); writer.close()
                prior = inventory_pdf(probe, operation_limit=2)
                self.assertTrue(prior['attachments']['scanComplete'])
                resumed = bounded_inventory_pdf(probe, previous=prior)
                self.assertEqual(resumed['attachments'], prior['attachments'])
                self.assertFalse(any(g['reason'] == 'attachment_scan_time_limit' for g in resumed['gaps']))


if __name__ == '__main__': unittest.main()
