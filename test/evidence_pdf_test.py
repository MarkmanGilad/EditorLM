"""Fast assembly/failure tests; generated PDFs stand in for LibreOffice here."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))
import evidence_pdf as pdf
spec = importlib.util.spec_from_file_location('builder', TOOLS / 'build-evidence-pdf.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
from pypdf import PdfWriter, PdfReader
from pypdf.annotations import Link
from pypdf.generic import NameObject, DictionaryObject, ArrayObject, NumberObject


class FakeRenderer:
    version = '7.6.7.2'
    version_status = 'identified'

    def __init__(self, directory, deadline):
        self.directory, self.deadline = directory, deadline
        self.calls = 0

    def fail(self, code):
        raise pdf.EvidenceError(code, self.version, self.version_status)

    def render(self, inputs):
        self.calls += 1
        folder = self.directory / f'fake-{self.calls}'
        folder.mkdir()
        outputs = []
        for source in inputs:
            writer = PdfWriter()
            writer.add_blank_page(width=595.3, height=841.89)
            if source.name == 'cover-1.html':
                writer.add_blank_page(width=595.3, height=841.89)
            for n, uri in enumerate(re.findall(r'href="([^"]+)"', source.read_text(encoding='utf-8'))):
                # Duplicate rectangles represent wrapped lines of the same logical row.
                for offset in (0, 6):
                    writer.add_annotation(0, Link(rect=(60, 60 + n * 15 + offset, 180, 65 + n * 15 + offset), url=uri))
            output = folder / (source.stem + '.pdf')
            writer.write(output)
            outputs.append(output)
        return outputs


class EvidenceTest(unittest.TestCase):
    def test_writer_layout_preserves_content_links_and_cell_style(self):
        ns = {k: f'urn:oasis:names:tc:opendocument:xmlns:{v}:1.0' for k, v in
              [('office', 'office'), ('style', 'style'), ('table', 'table'), ('text', 'text'), ('fo', 'xsl-fo-compatible')]}
        xml = '''<office:document-content xmlns:office="{office}" xmlns:style="{style}" xmlns:table="{table}" xmlns:text="{text}" xmlns:fo="{fo}" xmlns:xlink="http://www.w3.org/1999/xlink">
        <office:automatic-styles><style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:background-color="#eef4ff"/></style:style></office:automatic-styles>
        <office:body><office:text><table:table><table:table-header-rows><table:table-row><table:table-cell table:style-name="Cell"><text:p>Title</text:p><text:p><text:a xlink:href="https://editorlm.invalid/target/toc/0">1</text:a></text:p></table:table-cell></table:table-row></table:table-header-rows></table:table><text:p/></office:text></office:body></office:document-content>'''.format(**ns)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'navigation.odt'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('mimetype', b'application/vnd.oasis.opendocument.text')
                archive.writestr('content.xml', xml)
            pdf.keep_table_rows(path)
            with zipfile.ZipFile(path) as archive:
                self.assertEqual(archive.read('mimetype'), b'application/vnd.oasis.opendocument.text')
                root = ET.fromstring(archive.read('content.xml'))
            self.assertIsNotNone(root.find('.//table:table-header-rows', ns))
            self.assertEqual(root.find('.//text:a', ns).get('{http://www.w3.org/1999/xlink}href'), 'https://editorlm.invalid/target/toc/0')
            trailing = root.find('office:body/office:text', ns)[-1]
            self.assertEqual(trailing.get(f'{{{ns["text"]}}}style-name'), 'EditorLmTrailingParagraph')
            self.assertEqual(len(trailing), 0)
            styles = root.find('office:automatic-styles', ns)
            cell = next(s for s in styles if s.get(f'{{{ns["style"]}}}name') == 'EditorLmCell0')
            self.assertEqual(cell.find('style:table-cell-properties', ns).get(f'{{{ns["fo"]}}}background-color'), '#eef4ff')
            self.assertEqual(root.find('.//style:table-row-properties', ns).get(f'{{{ns["fo"]}}}keep-together'), 'always')

    def test_writer_trailing_paragraph_only_minimizes_empty_content(self):
        office = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0'
        style = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0'
        table = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0'
        text = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0'
        fo = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0'
        for content, minimized in [('', True), ('Meaningful text', False), ('<text:bookmark text:name="anchor"/>', False)]:
            with self.subTest(content=content), tempfile.TemporaryDirectory() as tmp:
                xml = f'<office:document-content xmlns:office="{office}" xmlns:style="{style}" xmlns:table="{table}" xmlns:text="{text}"><office:automatic-styles/><office:body><office:text><table:table/><text:p>{content}</text:p></office:text></office:body></office:document-content>'
                target = Path(tmp) / 'navigation.odt'
                with zipfile.ZipFile(target, 'w') as archive:
                    archive.writestr('content.xml', xml)
                pdf.keep_table_rows(target)
                with zipfile.ZipFile(target) as archive:
                    root = ET.fromstring(archive.read('content.xml'))
                paragraph = root.find(f'{{{office}}}body/{{{office}}}text')[-1]
                self.assertEqual(paragraph.get(f'{{{text}}}style-name') == 'EditorLmTrailingParagraph', minimized)
                if minimized:
                    props = root.find(f'{{{office}}}automatic-styles/{{{style}}}style/{{{style}}}paragraph-properties')
                    self.assertEqual(props.get(f'{{{fo}}}line-height'), '1pt')
                else:
                    original = ET.fromstring(xml).find(f'{{{office}}}body/{{{office}}}text')[-1]
                    self.assertEqual(ET.tostring(paragraph), ET.tostring(original))

    def setUp(self):
        runtime = patch.dict(os.environ, {'EDITORLM_MANAGED_RUNTIME': sys.executable,
                                         'EDITORLM_MANAGED_RUNTIME_VERSION': sys.version.split()[0]})
        runtime.start()
        self.addCleanup(runtime.stop)
        self.temp = tempfile.TemporaryDirectory(prefix='editorlm-evidence-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        for directory in ('sources', 'work', '.editorlm/tmp', '.editorlm/state'):
            (self.root / directory).mkdir(parents=True, exist_ok=True)
        self.original = self.root / 'sources/a.pdf'
        writer = PdfWriter()
        writer.add_blank_page(width=201, height=300)
        writer.add_blank_page(width=202, height=300)
        writer.write(self.original)
        self.hash = pdf.sha256(self.original)
        self.registry = self.root / '.editorlm/state/source-registry.json'
        from source_state import create_source_lifecycle, empty_source_registry
        self.registry.write_text(json.dumps(dict(empty_source_registry(), sources={'sources/a.pdf': dict(create_source_lifecycle(self.hash), sourceSha256=self.hash)})))
        self.page = {'sourcePath': 'sources/a.pdf', 'pageNumber': 1, 'reason': 'Evidence <text> & details'}
        self.selection = {'schemaVersion': 3, 'outputPath': 'work/packet.pdf', 'pages': [self.page]}

    def build(self, selection=None):
        (self.root / '.editorlm/tmp/selection.json').write_text(json.dumps(selection or self.selection), encoding='utf-8')
        with patch.object(builder, 'Renderer', FakeRenderer):
            return builder.build(self.root, '.editorlm/tmp/selection.json')

    def sections(self, index=True):
        selection = {'schemaVersion': 5, 'outputPath': 'work/packet.pdf', 'sections': [
            {'id': 'one', 'title': 'אחד', 'summary': 'Summary', 'pages': [self.page]},
            {'id': 'two', 'title': 'Two', 'summary': 'Summary', 'pages': [self.page]}]}
        for group in selection['sections']:
            group['documents'] = [{'id': 'doc', 'title': 'Report', 'date': 'Unknown', 'dateType': 'unknown',
                'summary': 'Synthetic', 'sourceLabel': 'Record', 'summaryBasis': 'Fixture', 'occurrences': [1]}]
        if index:
            selection['index'] = {'title': 'מפתח'}
        return selection

    def assert_unpublished(self):
        self.assertFalse((self.root / 'work/packet.pdf').exists())
        self.assertEqual(list((self.root / '.editorlm/knowledge/evidence').glob('*.json')), [])

    def test_sections_multi_page_cover_repeated_source_and_navigation(self):
        result = self.build(self.sections())
        manifest = json.loads((self.root / result['manifestPath']).read_text(encoding='utf-8'))
        self.assertEqual(result['pageCount'], 6)
        self.assertEqual([x['type'] for x in manifest['pages']], ['index', 'cover', 'source', 'cover', 'cover', 'source'])
        self.assertEqual([x['outputPage'] for x in manifest['index']['entries']], [2, 3, 4, 6, 1])
        self.assertEqual([len(x['annotations']) for x in manifest['index']['entries']], [2, 4, 2, 4, 4])
        self.assertEqual(manifest['renderer']['version'], '7.6.7.2')
        self.assertEqual(len(manifest['index']['passes']), 2)
        self.assertEqual(result['verification']['visualReview'], 'not_performed')
        self.assertEqual(pdf.sha256(self.original), self.hash)
        self.assertEqual(list((self.root / '.editorlm/tmp').glob('evidence-run-*')), [])
        self.assertEqual(list((self.root / '.editorlm/tmp').glob('lo-*')), [])

    def test_document_navigation_partitions_approved_pages_and_recalculates_targets(self):
        selection = self.sections()
        selection['schemaVersion'] = 5
        for group in selection['sections']:
            group['pages'] = [self.page, {**self.page, 'pageNumber': 2}]
            group['documents'] = [{'id': 'doc1', 'title': 'Report', 'date': '2019', 'dateType': 'visit',
                'summary': 'Possible finding.', 'sourceLabel': 'Medical record',
                'occurrences': [1, 2], 'summaryBasis': 'work/index.md#finding'}]
        result = self.build(selection)
        manifest = json.loads((self.root / result['manifestPath']).read_text(encoding='utf-8'))
        self.assertEqual([p['sourcePage'] for p in manifest['pages'] if p['type'] == 'source'], [1,2,1,2])
        self.assertEqual([s['documents'][0]['outputPages'][0] for s in manifest['sections']], [3,7])
        self.assertEqual(manifest['sections'][1]['documents'][0]['sourcePages'], [1,2])
        self.assertEqual(manifest['index']['entries'][-1]['targetId'], 'toc')
        self.assertEqual(len(manifest['index']['entries'][-1]['annotations']), 4)
        self.assertEqual(len(manifest['index']['passes']), 2)
        self.assertEqual(pdf.sha256(self.original), self.hash)
        html = pdf.index_html('Contents', selection['sections'], {'one/0':2,'two/0':5}, {}, 'English')
        self.assertNotIn('sources/', html)
        self.assertEqual(html.count('Possible finding'), 2)
        self.assertEqual(html.count('class="page-link"'), 4)

    def test_removed_kind_is_rejected_but_followup_date_type_is_supported(self):
        selection = self.sections()
        selection['schemaVersion'] = 5
        for group in selection['sections']:
            group['documents'] = [{'id': 'followup', 'title': 'Follow-up', 'date': '2026', 'dateType': 'followup',
                'summary': 'Observed follow-up.', 'sourceLabel': 'Record',
                'occurrences': list(range(1, len(group['pages']) + 1)), 'summaryBasis': 'work/index.md#followup'}]
        pdf.validate_selection(selection)
        selection['sections'][0]['documents'][0]['kind'] = 'document'
        with self.assertRaises(pdf.EvidenceError):
            pdf.validate_selection(selection)

    def test_shared_document_rows_keep_unique_pages_and_all_link_rectangles(self):
        selection = self.sections()
        selection['schemaVersion'] = 5
        for group in selection['sections']:
            group['pages'] = [self.page, {**self.page, 'pageNumber': 2}]
            group['documents'] = [
                {'id': f'doc{i}', 'title': f'Visit {i}', 'date': '2019', 'dateType': 'visit',
                 'summary': 'Finding', 'sourceLabel': 'Record',
                 'occurrences': list(range(first, last + 1)), 'summaryBasis': 'work/index.md#visit'}
                for i, (first, last) in enumerate([(1, 1), (1, 2), (2, 2)], 1)]
        result = self.build(selection)
        manifest = json.loads((self.root / result['manifestPath']).read_text(encoding='utf-8'))
        self.assertEqual([p['sourcePage'] for p in manifest['pages'] if p['type'] == 'source'], [1, 2, 1, 2])
        entries = manifest['index']['entries']
        self.assertEqual(len({e['targetId'] for e in entries}), len(entries))
        by_id = {e['targetId']: e for e in entries}
        for section, start in zip(manifest['sections'], [3, 7]):
            docs = section['documents']
            self.assertEqual([d['outputPages'][0] for d in docs], [start, start, start + 1])
            self.assertEqual([d['outputPages'][-1] for d in docs], [start, start + 1, start + 1])
            self.assertEqual([d['sourcePages'] for d in docs], [[1], [1, 2], [2]])
            self.assertEqual(len(by_id[f'{section["id"]}/1']['annotations']), 8)
            self.assertEqual(len(by_id[f'{section["id"]}/2']['annotations']), 4)
        self.assertEqual(manifest['verification']['links'], 'passed')
        self.assertEqual(pdf.sha256(self.original), self.hash)

    def test_interleaved_shared_pages_and_reverse_reading_order(self):
        writer = PdfWriter()
        for n in range(1, 7): writer.add_blank_page(width=200+n, height=300)
        writer.write(self.original)
        other = self.root / 'sources/b.pdf'
        writer = PdfWriter()
        for n in range(2): writer.add_blank_page(width=400+n, height=300)
        writer.write(other)
        from source_state import create_source_lifecycle, empty_source_registry
        self.registry.write_text(json.dumps(dict(empty_source_registry(), sources={
            'sources/a.pdf': dict(create_source_lifecycle(pdf.sha256(self.original)), sourceSha256=pdf.sha256(self.original)),
            'sources/b.pdf': dict(create_source_lifecycle(pdf.sha256(other)), sourceSha256=pdf.sha256(other))})))
        selection = self.sections()
        group = selection['sections'][0]
        selection['sections'] = [group]
        group['pages'] = [{**self.page, 'pageNumber': n} for n in [1,2,3]] + [
            {**self.page, 'sourcePath': 'sources/b.pdf', 'pageNumber': n} for n in [1,2]] + [
            {**self.page, 'pageNumber': n} for n in [4,5,6]]
        base = group['documents'][0]
        group['documents'] = [{**base, 'id': f'doc{i}', 'occurrences': positions}
            for i, positions in enumerate([[1,2,3], [4,5], [3,6,7,8], [8,2,3]])]
        result = self.build(selection)
        m = json.loads((self.root/result['manifestPath']).read_text(encoding='utf-8'))
        docs = m['sections'][0]['documents']
        self.assertEqual(docs[2]['sourcePages'], [3,4,5,6])
        self.assertEqual(docs[3]['sourcePages'], [6,2,3])
        self.assertEqual(docs[2]['outputPages'], [5,8,9,10])
        self.assertEqual(docs[3]['outputPages'], [10,4,5])
        self.assertNotIn('outputPageStart', docs[2])
        self.assertEqual(len([p for p in m['pages'] if p['type']=='source']), 8)
        targets = {f'one/{n}': n+2 for n in range(1,9)}
        html = pdf.document_table(group, targets, 'English')
        self.assertIn('target/one/3">5</a>, <a class="page-link" style="white-space:nowrap" href="https://editorlm.invalid/target/one/6">8-10</a>', html)
        self.assertIn('target/one/8">10</a>, <a class="page-link" style="white-space:nowrap" href="https://editorlm.invalid/target/one/2">4-5</a>', html)
        entries = {e['targetId']: e for e in m['index']['entries']}
        self.assertTrue(all(entries[f'one/{n}']['annotations'] for n in [1,4,3,6,8,2]))
        self.assertEqual(m['verification']['links'], 'passed')

    def test_flat_index_and_sections_without_index(self):
        self.selection['index'] = {'title': 'Index'}
        result = self.build()
        manifest = json.loads((self.root / result['manifestPath']).read_text())
        self.assertEqual(manifest['index']['entries'][0]['targetId'], 'flat/1')
        self.assertEqual(manifest['outlines'], [])
        with self.assertRaises(pdf.EvidenceError):
            self.build(self.sections(False))

    def test_hash_ignores_mtime_but_catches_same_size_change(self):
        info = self.original.stat()
        os.utime(self.original, (info.st_atime + 10, info.st_mtime + 10))
        self.build()
        self.selection['outputPath'] = 'work/changed.pdf'
        self.original.write_bytes(self.original.read_bytes().replace(b'201', b'209'))
        os.utime(self.original, (info.st_atime, info.st_mtime))
        with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_source_changed'):
            self.build()

    def test_missing_hash_and_source_change_during_assembly(self):
        record = json.loads(self.registry.read_text())
        record['sources']['sources/a.pdf'].pop('sourceSha256')
        self.registry.write_text(json.dumps(record))
        with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_pdf_failed'):
            self.build()
        record['sources']['sources/a.pdf']['sourceSha256'] = self.hash
        self.registry.write_text(json.dumps(record))
        assemble = builder.assemble
        def changing(*args):
            result = assemble(*args)
            self.original.write_bytes(self.original.read_bytes() + b'\n')
            return result
        with patch.object(builder, 'assemble', changing), self.assertRaisesRegex(pdf.EvidenceError, 'evidence_source_changed'):
            self.build()
        self.assert_unpublished()

    def test_encrypted_out_of_bounds_and_existing_output(self):
        self.page['pageNumber'] = 99
        with self.assertRaisesRegex(pdf.EvidenceError, 'invalid_evidence_page'):
            self.build()
        self.page['pageNumber'] = 1
        self.build()
        before = (self.root / 'work/packet.pdf').read_bytes()
        with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_output_exists'):
            self.build()
        self.assertEqual((self.root / 'work/packet.pdf').read_bytes(), before)
        self.selection['outputPath'] = 'work/encrypted.pdf'
        writer = PdfWriter(); writer.add_blank_page(width=201, height=300); writer.encrypt('secret'); writer.write(self.original)
        record = json.loads(self.registry.read_text())
        from source_state import advance_source_version
        record['sources']['sources/a.pdf']['sourceSha256'] = pdf.sha256(self.original)
        advance_source_version(record['sources']['sources/a.pdf'], pdf.sha256(self.original))
        self.registry.write_text(json.dumps(record))
        with self.assertRaisesRegex(pdf.EvidenceError, 'encrypted_evidence_pdf'):
            self.build()

    def test_missing_link_and_corrupt_post_write_destination_fail_closed(self):
        replace = builder.replace_links
        def wrong(writer, count, targets, navigation_pages=None):
            annotations = replace(writer, count, targets, navigation_pages)
            ann = pdf.link_annotations(writer.pages[0])[0]
            ann['/A']['/D'][0] = writer.pages[0].indirect_reference
            return annotations
        with patch.object(builder, 'replace_links', wrong), self.assertRaises(pdf.EvidenceError) as caught:
            self.build(self.sections())
        self.assertEqual(caught.exception.code, 'evidence_link_invalid')
        self.assertEqual(caught.exception.version, '7.6.7.2')
        self.assert_unpublished()
        def missing(writer, count, targets, navigation_pages=None):
            del writer.pages[0]['/Annots']
            return replace(writer, count, targets, navigation_pages)
        with patch.object(builder, 'replace_links', missing), self.assertRaisesRegex(pdf.EvidenceError, 'evidence_link_invalid'):
            self.build(self.sections())
        self.assert_unpublished()

    def test_extra_rectangle_fails(self):
        replace = builder.replace_links
        def extra(writer, count, targets, navigation_pages=None):
            annotations = replace(writer, count, targets, navigation_pages)
            writer.pages[0]['/Annots'].append(writer.pages[0]['/Annots'][0])
            return annotations
        with patch.object(builder, 'replace_links', extra), self.assertRaisesRegex(pdf.EvidenceError, 'evidence_link_invalid'):
            self.build(self.sections())
        self.assert_unpublished()

    def test_pagination_budget_and_renderer_failure_diagnostic(self):
        render = FakeRenderer.render
        def growing(renderer, inputs):
            outputs = render(renderer, inputs)
            if inputs[0].name == 'index.html':
                w = PdfWriter(clone_from=outputs[0])
                for _ in range(renderer.calls):
                    w.add_blank_page(width=595.3, height=841.89)
                w.write(outputs[0])
            return outputs
        with patch.object(FakeRenderer, 'render', growing), self.assertRaisesRegex(pdf.EvidenceError, 'evidence_pagination_unstable'):
            self.build(self.sections())
        self.assert_unpublished()
        with patch.object(FakeRenderer, 'render', side_effect=pdf.EvidenceError('evidence_timeout')), self.assertRaises(pdf.EvidenceError) as caught:
            self.build(self.sections())
        self.assertEqual(caught.exception.version, '7.6.7.2')

    def test_renderer_missing_and_version_probe_failure(self):
        with patch.object(pdf, 'find_soffice', return_value=None), self.assertRaises(pdf.EvidenceError) as caught:
            pdf.Renderer(self.root, pdf.Deadline())
        self.assertEqual(caught.exception.version_status, 'renderer_missing')
        with patch.object(pdf, 'find_soffice', return_value=Path('soffice')), patch.object(pdf.Renderer, 'run', side_effect=pdf.EvidenceError('evidence_render_failed')):
            renderer = pdf.Renderer(self.root, pdf.Deadline())
            self.assertEqual(renderer.version, 'unknown')
            self.assertEqual(renderer.version_status, 'probe_failed')

    def test_pdf_precision_round_trip_and_actual_process_timeout(self):
        writer = PdfWriter()
        page = writer.add_blank_page(width=595.303937007874, height=841.889763779528)
        expected = pdf.page_signature(page)
        file = self.root / 'precision.pdf'
        writer.write(file)
        self.assertEqual(pdf.page_signature(PdfReader(file).pages[0]), expected)
        renderer = object.__new__(pdf.Renderer)
        renderer.exe = Path(sys.executable)
        renderer.deadline = pdf.Deadline()
        renderer.version, renderer.version_status = '26.8.0.3', 'identified'
        with self.assertRaises(pdf.EvidenceError) as caught:
            renderer.run(['-c', 'import time; time.sleep(10)'], limit=0.1)
        self.assertEqual(caught.exception.code, 'evidence_timeout')
        self.assertEqual(caught.exception.version, '26.8.0.3')

    def test_deadline_and_publication_collision_preserve_existing_files(self):
        with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_timeout'):
            pdf.Deadline(-1).remaining(30)
        link = os.link
        def racing(source, target):
            if Path(target).name == 'packet.pdf':
                Path(target).write_bytes(b'other writer')
            return link(source, target)
        with patch.object(builder.os, 'link', racing), self.assertRaisesRegex(pdf.EvidenceError, 'evidence_publish_failed'):
            self.build()
        self.assertEqual((self.root / 'work/packet.pdf').read_bytes(), b'other writer')
        self.assertEqual(len(list((self.root / '.editorlm/tmp/evidence-publish').glob('*.json'))), 1)

    def test_memory_snapshots_and_fallback_publication(self):
        original_assemble = builder.assemble
        def inspect(*args):
            self.assertEqual(list(args[4].glob('source-*.pdf')), [])
            self.assertEqual(args[3]['sources/a.pdf']['reader'].stream.getvalue(), self.original.read_bytes())
            return original_assemble(*args)
        with patch.object(builder.os, 'link', side_effect=OSError('unsupported')), patch.object(builder, 'assemble', inspect):
            result = self.build()
        manifest = json.loads((self.root / result['manifestPath']).read_text())
        self.assertEqual(pdf.sha256(self.root / result['outputPath']), manifest['outputSha256'])

    def test_cleanup_failure_does_not_mask_success(self):
        # Simulate Windows access denial during TemporaryDirectory's recursive removal.
        # Recent Python patch versions also pass dir_fd and _onexc_kwargs.
        def denied(path, onexc, **kwargs):
            locked = Path(path) / 'locked'
            locked.touch()
            onexc(os.unlink, str(locked), PermissionError('locked'))
        with patch('tempfile._shutil.rmtree', side_effect=denied), patch('tempfile._os.unlink', side_effect=PermissionError('locked')):
            result = self.build()
        self.assertTrue((self.root / result['outputPath']).is_file())
        self.assertTrue((self.root / result['manifestPath']).is_file())

    def test_recovery_conflict_and_private_traceback(self):
        output_id = hashlib.sha256(b'work/packet.pdf').hexdigest()[:16]
        directory = self.root / '.editorlm/tmp/evidence-publish'
        directory.mkdir()
        marker = directory / (output_id + '.json')
        marker.write_text('[]')
        with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_recovery_conflict'):
            self.build()
        self.assertEqual(marker.read_text(), '[]')
        marker.unlink()
        with patch.object(builder, 'assemble', side_effect=RuntimeError('PRIVATE_DETAIL')), self.assertRaisesRegex(pdf.EvidenceError, '^evidence_pdf_failed$'):
            self.build()
        self.assertIn('PRIVATE_DETAIL', (directory / (output_id + '.log')).read_text())
        self.assert_unpublished()

    def test_isolated_version_profile_and_cleanup(self):
        calls = []
        def run(renderer, args, limit=30):
            calls.append(args)
            self.assertTrue(args[0].startswith('-env:UserInstallation=file:'))
            return __import__('subprocess').CompletedProcess(args, 0, 'LibreOffice 26.8.0.3', '')
        with patch.object(pdf, 'find_soffice', return_value=Path('soffice')), patch.object(pdf.Renderer, 'run', run):
            renderer = pdf.Renderer(self.root / '.editorlm/tmp', pdf.Deadline())
        self.assertEqual(renderer.version, '26.8.0.3')
        self.assertEqual(calls[0][1], '--version')
        self.assertFalse(list((self.root / '.editorlm').glob('lo-*')))

    def test_fallback_partial_copy_is_preserved_for_inspection(self):
        output_id = hashlib.sha256(b'work/packet.pdf').hexdigest()[:16]
        original = builder.publish_file
        def interrupted(source, target):
            if target.name == 'packet.pdf':
                with target.open('xb') as stream:
                    stream.write(b'partial')
                raise OSError('disk full')
            return original(source, target)
        with patch.object(builder.os, 'link', side_effect=OSError('unsupported')), patch.object(builder, 'publish_file', interrupted):
            with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_publish_failed'):
                self.build()
        with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_recovery_conflict'):
            self.build()
        self.assertEqual((self.root / 'work/packet.pdf').read_bytes(), b'partial')
        self.assertTrue((self.root / f'.editorlm/tmp/evidence-publish/{output_id}.json').is_file())

    def test_failure_log_once_replaced_and_validation_is_quiet(self):
        log = builder.write_failure_log
        with patch.object(builder, 'write_failure_log', wraps=log) as logged:
            for detail in ('FIRST_PRIVATE_FAILURE', 'LATEST_PRIVATE_FAILURE'):
                with patch.object(builder, 'assemble', side_effect=RuntimeError(detail)):
                    with self.assertRaisesRegex(pdf.EvidenceError, 'evidence_pdf_failed'):
                        self.build()
            self.assertEqual(logged.call_count, 2)
            invalid = dict(self.selection, schemaVersion=2)
            with self.assertRaisesRegex(pdf.EvidenceError, 'invalid_evidence_selection'):
                self.build(invalid)
            self.assertEqual(logged.call_count, 2)
        contents = next((self.root / '.editorlm/tmp/evidence-publish').glob('*.log')).read_text()
        self.assertIn('LATEST_PRIVATE_FAILURE', contents)
        self.assertNotIn('FIRST_PRIVATE_FAILURE', contents)

    def test_publication_finishes_after_internal_deadline(self):
        original = builder.publish_file
        def expire_during_first_copy(source, target):
            # Admission has succeeded. Expire the assembly budget just as the
            # fallback copy starts, including before its verification hashes.
            deadline.end = 0
            return original(source, target)
        deadline = pdf.Deadline()
        with patch.object(builder, 'Deadline', return_value=deadline), \
             patch.object(builder.os, 'link', side_effect=OSError('unsupported')), \
             patch.object(builder, 'publish_file', expire_during_first_copy):
            result = self.build()
        self.assertTrue((self.root / result['outputPath']).is_file())
        self.assertTrue((self.root / result['manifestPath']).is_file())
        self.assertFalse(list((self.root / '.editorlm/tmp/evidence-publish').glob('*.json')))

    def test_runtime_and_settings_diagnostics(self):
        for changes in ({'EDITORLM_MANAGED_RUNTIME': '', 'EDITORLM_MANAGED_RUNTIME_VERSION': ''},
                        {'EDITORLM_MANAGED_RUNTIME_VERSION': '3.1.0'}):
            with patch.dict(os.environ, changes), self.assertRaisesRegex(pdf.EvidenceError, 'wrong_runtime'):
                self.build()
        (self.root / '.editorlm/PROJECT_SETTINGS.md').write_text('artifact_language: unknown')
        with self.assertRaisesRegex(pdf.EvidenceError, 'project_settings_invalid'):
            self.build(self.sections())

    def test_shared_schema_cases(self):
        cases = json.loads((Path(__file__).parent / 'evidenceSelectionCases.json').read_text(encoding='utf-8'))
        for case in cases:
            with self.subTest(case=case['name']):
                if case['valid']:
                    pdf.validate_selection(copy.deepcopy(case['selection']))
                else:
                    with self.assertRaises(pdf.EvidenceError):
                        pdf.validate_selection(copy.deepcopy(case['selection']))


if __name__ == '__main__':
    unittest.main()
