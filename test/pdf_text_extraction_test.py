"""End-to-end PDF text, publication and deliberate single-document restart tests."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from unittest.mock import patch

from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NullObject, NumberObject

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))
from pdf_reader import read_pdf
from pdf_text import PdfTextExtractor, SavedPdfText, _Glyph, _line_text, _logical
from source_state import create_source_lifecycle, empty_source_registry, source_revision
from pdf_targeted_review_test import reviewed_ocr_fixture


def tool(name):
    spec = importlib.util.spec_from_file_location(name, TOOLS / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ocr = tool('ocr-source')
direct = tool('extract-source')
HEBREW = 'ליווי שבועי'
ENGLISH = 'weekly guidance'
VOWELS = 'שָׁלוֹם עוֹלָם מִשְׁפָּט מְנֻקָּד שֶׁנִּקְרָא בְּעִבְרִית'


def digital_pdf(path, *, blanks=False, overlap=False, columns=False, numbered=False, rotated=False, negative_font=False,
                paint=None, alphabet=None):
    """Fixed-pitch visual glyphs encoded with a real PDF ToUnicode CMap."""
    writer = PdfWriter()
    symbols = alphabet or [chr(0x5d0 + i) for i in range(27)]
    codes = {ch: 65 + i for i, ch in enumerate(symbols)}
    mapping = {n: chr(n) for n in range(32, 127)}
    mapping.update({n: ch for ch, n in codes.items()})
    cmap = DecodedStreamObject()
    pairs = '\n'.join(f'<{n:02X}> <{ord(ch):04X}>' for n, ch in mapping.items())
    cmap.set_data(('/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
                   '/CMapName /Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n'
                   f'{len(mapping)} beginbfchar\n{pairs}\nendbfchar\nendcmap\n'
                   'CMapName currentdict /CMap defineresource pop\nend end\n').encode('ascii'))
    font = DictionaryObject({
        NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
        NameObject('/BaseFont'): NameObject('/Courier'), NameObject('/ToUnicode'): writer._add_object(cmap)})
    fonts = DictionaryObject({NameObject('/F1'): writer._add_object(font)})
    if blanks:
        writer.add_blank_page(width=600, height=800)
    for separate in (False, True):
        page = writer.add_blank_page(width=600, height=800)
        if separate:
            page[NameObject('/Rotate')] = NumberObject(90)
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): fonts})
        commands = []
        def draw(text, x, y):
            font_spec = '-10 Tf -100 Tz' if negative_font else '10 Tf'
            if negative_font:
                y = 800 - y
            hexes = [f'{codes.get(ch, ord(ch)):02X}' for ch in text]
            for index, piece in enumerate(hexes if separate else [''.join(hexes)]):
                commands.append(f'BT /F1 {font_spec} {x+index*6} {y} Td <{piece}> Tj ET')
        if paint:
            paint(commands, draw, separate)
        else:
            for row in range(2):
                y = 700 - 30 * row
                draw(HEBREW[::-1] + (str(row+1) if columns else ''), 400, y)
                draw(ENGLISH + (str(row+1) if columns else ''), 70, y if columns else y - 15)
        if numbered:
            draw('page two' if separate else 'page one', 80, 610)
        if overlap:
            draw('אב', 400, 700)
        if negative_font:
            commands = ['q 1 0 0 -1 0 800 cm', *commands, 'Q']
        if rotated:
            commands = ['q 0 1 -1 0 800 0 cm', *commands, 'Q']
        stream = DecodedStreamObject()
        stream.set_data('\n'.join(commands).encode('ascii'))
        page[NameObject('/Contents')] = writer._add_object(stream)
    if blanks:
        writer.add_blank_page(width=600, height=800)
    writer.write(path)
    writer.close()


def local_project(root, factory=digital_pdf, **options):
    rel = 'sources/input.pdf'
    (root / 'sources').mkdir()
    original = root / rel
    factory(original, **options)
    sha = ocr.file_fingerprint(original)
    state = root / '.editorlm/state/source-registry.json'
    state.parent.mkdir(parents=True)
    record = dict(create_source_lifecycle(sha), sourceSha256=sha, format='pdf')
    registry = dict(empty_source_registry(), sources={rel: record})
    state.write_text(json.dumps(registry), encoding='utf-8')
    return original, rel, registry, state


def saved(root, record):
    p = record['lastProcessed']
    return ((root / p['parsedTextPath']).read_text(encoding='utf-8'),
            json.loads((root / p['locationMapPath']).read_text(encoding='utf-8')))


def queue_restart(root, rel, registry, processor='ocr'):
    record = registry['sources'][rel]
    revision = source_revision(record)
    p, pending = record['lastProcessed'], record.get('ocrPending') or {}
    log = pending.get('correctionsPath')
    if not log and p.get('ocrManifestPath'):
        log = Path(p['ocrManifestPath']).with_name('corrections.jsonl').as_posix()
    decisions = ocr.file_fingerprint(root / log) if log else None
    values = [rel, record['sourceId'], record['currentVersion'], record['sourceSha256'], revision['canonicalRevision'],
              p['canonicalTextSha256'], p['locationMapSha256'], pending.get('reviewQueuePath'), log, decisions]
    digest = hashlib.sha256(json.dumps(values, separators=(',', ':')).encode()).hexdigest()
    op = dict(revision, operationId='operation', ownerId='test', ownerPid=os.getpid(),
              startedAt='2026-12-01T00:00:00Z', heartbeatAt='2026-12-01T00:00:00Z')
    record['activeOperations'] = {'extraction': op}
    record['extractionRequest'] = dict(ocr.source_content_binding(record), id='test', operationId='operation',
                                       processor=processor, mode='ocr', languages=['eng', 'heb'], restart=digest,
                                       requestedAt=op['startedAt'])
    (root / '.editorlm/state/source-registry.json').write_text(json.dumps(registry), encoding='utf-8')
    return patch.dict(os.environ, EDITORLM_OCR_REQUEST_ID='test',
                      EDITORLM_SOURCE_OPERATION=json.dumps({'domain': 'extraction', 'operation': op}))


class PdfReadingOrder(unittest.TestCase):
    def test_both_routes_preserve_words_rotation_and_physical_blanks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            original, rel, registry, _ = local_project(root, blanks=True)
            text, entries = direct.extract_pdf(original)
            self.assertEqual([e['sourceLocation'] for e in entries], ['page[2]', 'page[3]'])
            self.assertEqual((text.count(HEBREW), text.count(ENGLISH)), (4, 4))
            with patch.object(ocr.azure_ocr, 'prepare', side_effect=AssertionError('No paid OCR')):
                ocr.process_ocr(root, rel, original, registry)
                ocr.process_ocr(root, rel, original, registry)
            record = registry['sources'][rel]
            value, mapping = saved(root, record)
            self.assertEqual(mapping['pageCount'], 4)
            self.assertEqual(len(mapping['pdfInventory']['pages']), 4)
            self.assertEqual([e['pageNumber'] for e in mapping['entries']], [1, 2, 3, 4])
            manifest = json.loads((root / record['lastProcessed']['ocrManifestPath']).read_text(encoding='utf-8'))
            for page, entry in zip(manifest['pages'], mapping['entries']):
                self.assertEqual(page['pdfTextExtraction'], entry['pdfTextExtraction'])
                self.assertEqual(page['pdfTextExtraction']['version'], 2)
                lines = value.splitlines()[entry['parsedTextLineStart']-1:entry['parsedTextLineEnd']]
                if page['page'] in (1, 4):
                    self.assertEqual(page['pdfTextExtraction']['method'], 'no-contents')
                    self.assertFalse(''.join(lines).strip())
                else:
                    self.assertEqual(lines, [HEBREW, ENGLISH] * 2)

    def test_page_without_content_needs_verified_empty_inventory(self):
        from pdf_source import inventory_pdf
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            original, rel, registry, _ = local_project(root, blanks=True)
            reader = read_pdf(original)[0]
            inventory = inventory_pdf(original)
            first = reader.pages[0]
            first[NameObject('/Contents')] = NullObject()

            def classified():
                return ocr.pdf_inputs(root, rel, registry['sources'][rel], reader, {}, inventory)[1]

            self.assertIn(1, classified())
            first[NameObject('/Annots')] = ArrayObject([DictionaryObject({NameObject('/Subtype'): NameObject('/Text')})])
            self.assertNotIn(1, classified())
            del first['/Annots']
            inventory['pages'][0]['scanStatus'] = 'partial'
            self.assertNotIn(1, classified())
            inventory['pages'][0]['scanStatus'] = 'complete'
            inventory['pages'][0]['appearanceRequired'] = True
            self.assertNotIn(1, classified())
            self.assertIn(4, classified())

    def test_character_rotation_and_viewer_rotation_are_independent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'rotated.pdf'
            for rotated, negative in ((True, False), (False, True), (True, True)):
                with self.subTest(rotated=rotated, negative_font=negative):
                    digital_pdf(path, rotated=rotated, negative_font=negative)
                    with PdfTextExtractor(read_pdf(path)[0]) as reader:
                        for n in (1, 2):
                            value, meta = reader.page(n)
                            self.assertEqual(value.splitlines(), [HEBREW, ENGLISH] * 2)
                            self.assertNotIn('warnings', meta)

    def test_mixed_numbers_latin_and_marks(self):
        self.assertEqual(_logical('ךיראתב -12.5 היה 19% (Think & Do) 03/04/2026 ןיא'),
                         'אין 03/04/2026 (Think & Do) 19% היה -12.5 בתאריך')
        self.assertEqual(_logical('םלוע (םולש) אל'), 'לא (שלום) עולם')
        self.assertEqual(_logical('הקידב )ב( וא )א( אל'), 'לא (א) או (ב) בדיקה')
        self.assertEqual(_logical('הקידב (ב) וא (א) אל'), 'לא (א) או (ב) בדיקה')
        self.assertEqual(_logical('םוימ( קוח'), 'חוק (מיום')
        self.assertEqual(_logical('קוחה ,)1.8.78'), '1.8.78), החוק')
        self.assertTrue(ocr.selectable_is_usable(VOWELS))
        self.assertFalse(ocr.selectable_is_usable('\u05b0' * 80))
        self.assertFalse(ocr.selectable_is_usable('א' + '\u05b0' * 80))
        self.assertFalse(ocr.selectable_is_usable('קצר'))
        # PDFium can emit several adjacent boxes for a single glyph origin.
        value, issue = _line_text([_Glyph(ch, i*2, i*2+2, 0, 12, origin)
                                   for i, (ch, origin) in enumerate(zip('לָׁש', [0, 2, 2, 2]))])
        self.assertIsNone(issue)
        self.assertEqual(value, unicodedata.normalize('NFC', 'שָׁל'))

    def test_real_geometry_separates_columns_and_marks_only_ambiguous_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'x.pdf'
            digital_pdf(path, columns=True)
            with PdfTextExtractor(read_pdf(path)[0]) as reader:
                for n in [1, 2]:
                    value, meta = reader.page(n)
                    self.assertEqual(value.splitlines(), ['1'+HEBREW, '2'+HEBREW, ENGLISH+'1', ENGLISH+'2'])
                    self.assertNotIn('warnings', meta)
            digital_pdf(path, overlap=True)
            with PdfTextExtractor(read_pdf(path)[0]) as reader:
                self.assertEqual(reader.page(1)[1]['warnings'], [{'line': 1, 'reason': 'overlapping_characters'}])

    def test_arabic_positioned_glyphs_preserve_vowels_signs_and_numeric_islands(self):
        self.assertEqual(_logical('−١٬٢٣٤٫٥٠ رعسلا'), 'السعر −١٬٢٣٤٫٥٠')
        self.assertEqual(_logical('١٩٪ ةبسنلا'), 'النسبة ١٩٪')
        self.assertEqual(_logical('USD 1,234.50 (٣) ريرقت'), 'تقرير (٣) USD 1,234.50')
        self.assertEqual(_logical('école de Paris ةسردم'), 'مدرسة école de Paris')
        self.assertEqual(_logical('١٩٪'), '١٩٪')
        self.assertEqual(_logical('مَلَعَ'), 'عَلَمَ')
        # A visual line made of three logical letters, each sharing its origin with a mark.
        glyphs = [_Glyph(ch, i*2, i*2+2, 0, 12, (i//2)*4) for i, ch in enumerate('مَلَعَ')]
        self.assertEqual(_line_text(glyphs), ('عَلَمَ', None))

    def test_arabic_selectable_columns_are_not_interleaved_or_sent_for_ocr(self):
        right, left = 'تفاصيل التقرير', 'ملخص التقرير'
        def paint(commands, draw, separate):
            for i in range(3):
                draw(left[::-1] + str(i), 70, 700-25*i)
                draw(right[::-1] + str(i), 400, 700-25*i)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            alphabet = ''.join(dict.fromkeys((left + right).replace(' ', '')))
            original, rel, registry, _ = local_project(root, paint=paint, alphabet=alphabet)
            before = original.read_bytes()
            with patch.object(ocr.azure_ocr, 'prepare', side_effect=AssertionError('No OCR for selectable Arabic')):
                ocr.process_ocr(root, rel, original, registry, selected_languages='auto')
            text, mapping = saved(root, registry['sources'][rel])
            self.assertEqual(original.read_bytes(), before)
            self.assertEqual([e['sourceLocation'] for e in mapping['entries']], ['page[1]', 'page[2]'])
            for entry in mapping['entries']:
                self.assertEqual(entry['pdfTextExtraction']['method'], 'pdfium-positions')
                lines = text.splitlines()[entry['parsedTextLineStart']-1:entry['parsedTextLineEnd']]
                self.assertEqual(lines, [str(i) + value for value in (right, left) for i in range(3)])

    def test_saved_native_text_survives_changed_languages_and_targeted_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            original, rel, registry, _ = local_project(root)
            old = 'A published, previously selected native text that must stay as it was.'
            with patch.object(PdfTextExtractor, 'page', return_value=(old, None)):
                ocr.process_ocr(root, rel, original, registry)
            with patch.object(PdfTextExtractor, 'page', side_effect=AssertionError('must read saved text')):
                ocr.process_ocr(root, rel, original, registry, selected_languages='heb')
                ocr.process_ocr(root, rel, original, registry, agent_vision_pages={1})
                initial = registry['sources'][rel]['lastProcessed'].copy()
                ocr.process_ocr(root, rel, original, registry, agent_vision_pages={1})
                self.assertEqual(initial, registry['sources'][rel]['lastProcessed'])
                p = registry['sources'][rel]['lastProcessed']
                value, mapping = saved(root, registry['sources'][rel])
                self.assertEqual(value.count(old), 2)
                self.assertNotIn('pdfTextExtraction', mapping['entries'][1])
                self.assertEqual(mapping['entries'][0]['visualReviewStatus'], 'pending')
                manifest = json.loads((root / p['ocrManifestPath']).read_text(encoding='utf-8'))
                self.assertEqual(manifest['pages'][0]['nativeTextBaseline']['origin'], 'pdf-selectable')
                self.assertEqual(manifest['pages'][1]['mode'], 'selectable')
                log = (root / p['ocrManifestPath']).with_name('corrections.jsonl')
                decision = dict(sourceBinding=manifest['sourceBinding'], itemId='page-0001', status='corrected',
                                reviewedText='Verified replacement', textOrigin='original_verified')
                log.write_text(json.dumps(decision) + '\n', encoding='utf-8')
                ocr.process_ocr(root, rel, original, registry, agent_vision_pages={1})
                self.assertEqual(initial, registry['sources'][rel]['lastProcessed'])
                ocr.process_ocr(root, rel, original, registry, selected_languages='eng')
                self.assertNotIn('Verified replacement', saved(root, registry['sources'][rel])[0])
                ocr.complete_review(root, rel, original, registry)
                ocr.process_ocr(root, rel, original, registry, selected_languages='eng')
                current = saved(root, registry['sources'][rel])[0]
                self.assertIn('Verified replacement', current)
                self.assertEqual(current.count(old), 1)
                # A second, superseding edit must not replace the already
                # approved wording until the next explicit review completion.
                p = registry['sources'][rel]['lastProcessed']
                log = (root / p['ocrManifestPath']).with_name('corrections.jsonl')
                previous_hash = ocr.read_corrections(log)['page-0001']['decisionHash']
                replacement = dict(decision, supersedes=previous_hash, reviewedText='Newer unpublished wording',
                                   note='Second visual inspection')
                with log.open('a', encoding='utf-8') as f:
                    f.write(json.dumps(replacement) + '\n')
                ocr.process_ocr(root, rel, original, registry, selected_languages='heb')
                current = saved(root, registry['sources'][rel])[0]
                self.assertIn('Verified replacement', current)
                self.assertNotIn('Newer unpublished wording', current)
                ocr.complete_review(root, rel, original, registry)
                self.assertIn('Newer unpublished wording', saved(root, registry['sources'][rel])[0])

    def test_direct_extraction_is_idempotent_and_review_uses_direct_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            original, rel, _, state = local_project(root)
            args = [sys.executable, '-B', str(TOOLS / 'extract-source.py'), '--project-root', tmp, '--source', rel]
            subprocess.run(args, check=True, capture_output=True)
            before = state.read_bytes()
            subprocess.run(args, check=True, capture_output=True)
            self.assertEqual(before, state.read_bytes())
            registry = json.loads(before)
            prior = SavedPdfText(root, rel, registry['sources'][rel])
            with patch.object(PdfTextExtractor, 'page', side_effect=AssertionError('must retain direct text')):
                ocr.process_ocr(root, rel, original, registry, agent_vision_pages={1})
            p = registry['sources'][rel]['lastProcessed']
            manifest = json.loads((root / p['ocrManifestPath']).read_text(encoding='utf-8'))
            self.assertEqual(manifest['pages'][0]['nativeTextBaseline']['origin'], 'pdf-page')
            self.assertEqual(saved(root, registry['sources'][rel])[0].splitlines()[0], prior.page(1))
            ocr.process_ocr(root, rel, original, registry, agent_vision_pages={2})
            p = registry['sources'][rel]['lastProcessed']
            manifest = json.loads((root / p['ocrManifestPath']).read_text(encoding='utf-8'))
            self.assertEqual([p['nativeTextBaseline']['origin'] for p in manifest['pages']], ['pdf-page'] * 2)

    def test_saved_native_hash_mismatch_stops_before_recognition(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            original, rel, registry, state = local_project(root)
            ocr.process_ocr(root, rel, original, registry)
            before = state.read_bytes()
            p = registry['sources'][rel]['lastProcessed']
            page = json.loads((root / p['ocrManifestPath']).read_text(encoding='utf-8'))['pages'][0]
            (root / page['rawTextPath']).write_text('different')
            with patch.object(ocr.azure_ocr, 'prepare', side_effect=AssertionError('preflight first')):
                with self.assertRaises(ocr.SourceReviewRouteConflict):
                    ocr.process_ocr(root, rel, original, registry, agent_vision_pages={1})
            self.assertEqual(before, state.read_bytes())

    def test_document_restart_is_explicit_and_committed_once(self):
        with reviewed_ocr_fixture() as (root, source, rel, registry, worker, _, recognition):
            record = registry['sources'][rel]
            old = record['lastProcessed']
            old_bytes = (root / old['parsedTextPath']).read_bytes()
            before_revision = source_revision(record)
            with self.assertRaises(ValueError):
                worker.process_ocr(root, rel, source, registry, restart_document=True)
            with queue_restart(root, rel, registry), patch.object(worker, 'save_state', wraps=worker.save_state) as commits:
                worker.process_ocr(root, rel, source, registry, restart_document=True)
                self.assertEqual(commits.call_count, 1)
                with self.assertRaises(ValueError):
                    worker.process_ocr(root, rel, source, registry, restart_document=True)
            updated = registry['sources'][rel]
            self.assertEqual(recognition.call_count, 2)
            self.assertEqual(updated['sourceId'], before_revision['sourceId'])
            self.assertEqual(updated['sourceSha256'], worker.file_fingerprint(source))
            self.assertEqual(source_revision(updated)['canonicalRevision'], before_revision['canonicalRevision'] + 1)
            self.assertEqual(updated['versions'][updated['currentVersion']]['domains']['embedding']['status'], 'pending')
            self.assertEqual(updated['lastProcessed']['ocrRecordedDecisionCount'], 0)
            self.assertEqual(updated['lastProcessed']['ocrReviewPendingCount'], 1)
            self.assertNotIn('Verified corrected transcription', saved(root, updated)[0])
            self.assertEqual((root / old['parsedTextPath']).read_bytes(), old_bytes)
            self.assertTrue((root / old['ocrManifestPath']).with_name('corrections.jsonl').read_text().strip())
            self.assertNotEqual(updated['lastProcessed']['ocrManifestPath'], old['ocrManifestPath'])

    def test_restart_preserves_old_generation_on_failure_or_late_decision(self):
        for failure in ('recognition', 'commit', 'decision'):
            with self.subTest(failure=failure), reviewed_ocr_fixture() as (root, source, rel, registry, worker, *_):
                state = root / '.editorlm/state/source-registry.json'
                old = registry['sources'][rel]['lastProcessed']
                log = (root / old['ocrManifestPath']).with_name('corrections.jsonl')
                with queue_restart(root, rel, registry):
                    before = state.read_bytes()
                    if failure == 'decision':
                        log.write_bytes(log.read_bytes() + b'\n')
                    if failure == 'commit':
                        guard = patch.object(worker, 'save_state', side_effect=RuntimeError('write failed'))
                    else:
                        guard = patch.object(worker.azure_ocr, 'prepare', side_effect=RuntimeError('recognition failed'))
                    with guard as call, self.assertRaises((ValueError, RuntimeError)):
                        worker.process_ocr(root, rel, source, registry, restart_document=True)
                    if failure == 'decision':
                        call.assert_not_called()
                    self.assertEqual(before, state.read_bytes())
                    self.assertEqual(old, registry['sources'][rel]['lastProcessed'])
                    self.assertIn('Verified corrected transcription', saved(root, registry['sources'][rel])[0])


if __name__ == '__main__':
    unittest.main()
