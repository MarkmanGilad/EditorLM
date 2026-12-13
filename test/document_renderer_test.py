"""Writer process contract; real rendering is recorded separately."""
import json
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

sys.path[:0] = [str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools')]
import office_renderer as renderer
from docx_source_probe import build_fixture
from pypdf import PdfWriter


class WriterTests(unittest.TestCase):
    def test_worker_deadline_leaves_time_for_office_to_exit(self):
        def fail(reason): raise ValueError(reason)
        with patch.object(renderer.time, 'time', return_value=100), \
             patch.object(renderer.subprocess, 'Popen') as popen, \
             patch.dict(os.environ, {'EDITORLM_PROCESS_DEADLINE': '150'}):
            process = popen.return_value.__enter__.return_value
            process.returncode = 0
            process.communicate.return_value = ('', '')
            renderer.run_office('fixture', [], 120, fail, 'writer')
            process.communicate.assert_called_once_with(timeout=38)
            renderer.run_office('fixture', [], 10, fail, 'writer')
            process.communicate.assert_called_with(timeout=10)
            os.environ['EDITORLM_PROCESS_DEADLINE'] = '105'
            with self.assertRaisesRegex(ValueError, 'writer_timeout'):
                renderer.run_office('fixture', [], 120, fail, 'writer')
            self.assertEqual(popen.call_count, 2)

    @unittest.skipUnless(sys.platform == 'win32', 'Windows Office profile path limits')
    def test_word_profile_stays_short_and_published_data_remains_under_the_project(self):
        with tempfile.TemporaryDirectory() as name, patch.dict(os.environ, {'LOCALAPPDATA': name}):
            scratch = Path(name) / 'Temp'
            scratch.mkdir()
            project = Path(name) / ('תיק פרויקט ' * 9 + 'פרטי') / '.editorlm'
            renderer.local_io_root(project).mkdir(parents=True)
            parent = renderer.office_profile_root(renderer.local_io_root(project))
            self.assertEqual(parent, scratch)
            with renderer.office_temporary_directory(parent, 'writer-') as profile:
                self.assertNotIn('?', profile.as_uri())
                (profile / 'source.docx').write_bytes(b'temporary')
            self.assertFalse(list(scratch.iterdir()))
            self.assertTrue(renderer.local_io_root(project).is_dir())
            self.assertEqual(renderer.office_profile_root(renderer.local_io_root(scratch)), scratch)

    def test_nested_office_helpers_clean_up_long_paths_after_success_and_error(self):
        with tempfile.TemporaryDirectory() as name:
            parent = Path(name).absolute() / 'תיק מסמכים'
            parent.mkdir()
            keep = parent / 'keep.txt'
            keep.write_bytes(b'unchanged')
            for abort in (False, True):
                try:
                    with renderer.office_temporary_directory(parent, 'writer-') as profile:
                        self.assertEqual(profile.parent, parent)
                        self.assertTrue(profile.as_uri().startswith('file:///'))
                        self.assertNotIn('?', str(profile))
                        # Simulate the deep paths created by LibreOffice even if
                        # ordinary file operations are limited on this machine.
                        deep = profile / ('dictionary-' * 9) / ('caption-' * 12) / ('a' * 78 + '.xhp')
                        self.assertGreater(len(str(deep)), 260)
                        if sys.platform == 'win32':
                            deep = Path('\\\\?\\' + str(deep))
                        deep.parent.mkdir(parents=True)
                        deep.write_bytes(b'help')
                        if abort:
                            raise ValueError('simulated failed export')
                except ValueError as exc:
                    self.assertTrue(abort)
                    self.assertEqual(str(exc), 'simulated failed export')
                self.assertEqual(list(parent.iterdir()), [keep])
                self.assertEqual(keep.read_bytes(), b'unchanged')

    def test_renderer_version_accepts_ubuntu_and_vendor_but_rejects_unknown_output(self):
        def fail(reason): raise ValueError(reason)
        accepted = ['LibreOffice 24.2.7.2 420(Build:2)\n',
                    'LibreOffice 24.2.7.2 abcdef1234567\n', 'LibreOffice 24.2.7.2']
        rejected = ['LibreOffice 24.2.7.2 unknown', 'LibreOffice 24.2.7.2 420(Build:x)',
                    'warning\nLibreOffice 24.2.7.2', 'LibreOffice 24.2.7.2\nextra', '']
        with tempfile.TemporaryDirectory() as name:
            for kind in (renderer.DocumentRenderer, renderer.PresentationRenderer):
                for output in accepted + rejected:
                    with self.subTest(renderer=kind.__name__, output=output), \
                         patch.object(renderer, 'find_soffice', return_value=Path('/usr/bin/soffice')), \
                         patch.object(renderer, 'run_office', return_value=subprocess.CompletedProcess([], 0, output, '')):
                        if output in accepted:
                            self.assertEqual(kind(Path(name), fail).version, '24.2.7.2')
                        else:
                            with self.assertRaisesRegex(ValueError, 'office_version_unidentified'):
                                kind(Path(name), fail)

    def test_missing_writer_and_real_timeout_are_explicit_failures(self):
        def fail(reason): raise ValueError(reason)
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            with patch.object(renderer, 'find_soffice', return_value=None):
                with self.assertRaisesRegex(ValueError, 'office_renderer_missing'):
                    renderer.DocumentRenderer(directory, fail)
            # Exercise the shared process termination path using only our own
            # short-lived child, never a user's Office process.
            with self.assertRaisesRegex(ValueError, 'writer_timeout'):
                renderer.run_office(sys.executable, ['-c', 'import time; time.sleep(10)'], 0.1, fail, 'writer')
            self.assertEqual(list(directory.iterdir()), [])

    def alternate_fixture(self, directory):
        from lxml import etree as XML
        source = build_fixture(directory)
        with zipfile.ZipFile(source) as package: files = {n: package.read(n) for n in package.namelist()}
        root = XML.fromstring(files['word/document.xml'])
        w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        mc = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
        block = XML.fromstring(('''<w:p xmlns:w="%s" xmlns:mc="%s"><mc:AlternateContent>
          <mc:Choice Requires="w"><w:r><w:t>INACTIVE CHOICE TEXT</w:t></w:r></mc:Choice>
          <mc:Fallback><w:r><w:t>VISIBLE FALLBACK TEXT</w:t></w:r></mc:Fallback>
        </mc:AlternateContent></w:p>''' % (w, mc)).encode())
        root.find('{' + w + '}body').insert(0, block)
        files['word/document.xml'] = XML.tostring(root)
        with zipfile.ZipFile(source, 'w') as package:
            for name, data in files.items(): package.writestr(name, data)
        return source

    def test_writer_uses_the_same_supported_alternate_view_as_inventory(self):
        from lxml import etree as XML
        with tempfile.TemporaryDirectory() as name:
            source = self.alternate_fixture(Path(name)); original = source.read_bytes()
            def fail(reason): raise ValueError(reason)
            prepared, policy = renderer.prepare_document_copy(original, fail)
            with zipfile.ZipFile(io.BytesIO(prepared)) as package:
                document = package.read('word/document.xml')
            self.assertIn(b'VISIBLE FALLBACK TEXT', document)
            self.assertNotIn(b'INACTIVE CHOICE TEXT', document)
            self.assertNotIn(b'AlternateContent', document)
            self.assertTrue(any(r['action'] == 'selected_supported_fallback' for r in policy['currentViewChanges']))
            with zipfile.ZipFile(io.BytesIO(original)) as package:
                root = XML.fromstring(package.read('word/document.xml'))
            fallback = next(root.iter('{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback'))
            fallback.getparent().remove(fallback)
            with self.assertRaisesRegex(ValueError, 'writer_alternate_fallback_unavailable'):
                renderer.select_current_document_view(root, 'word/document.xml', fail)
            self.assertEqual(source.read_bytes(), original)

    def test_renderer_fingerprint_tracks_libraries_and_resources_without_version_change(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); (root/'program').mkdir(); (root/'share').mkdir()
            exe = root/'program/soffice'; exe.write_bytes(b'fixed launcher')
            library = root/'program/engine.dll'; library.write_bytes(b'engine one')
            resource = root/'share/layout.xml'; resource.write_bytes(b'layout one')
            initial = renderer.document_renderer_environment(exe)
            self.assertEqual(renderer.document_renderer_environment(exe), initial)
            library.write_bytes(b'engine two')
            changed = renderer.document_renderer_environment(exe)
            self.assertNotEqual(changed['sha256'], initial['sha256'])
            self.assertEqual(changed['executable'], initial['executable'])
            resource.write_bytes(b'layout two')
            self.assertNotEqual(renderer.document_renderer_environment(exe)['sha256'], changed['sha256'])
            (root/'share/new-font.ttf').write_bytes(b'new bundled font')
            self.assertEqual(renderer.document_renderer_environment(exe)['fileCount'], initial['fileCount'] + 1)
    def revision_fixture(self, directory):
        from lxml import etree as XML
        source = build_fixture(directory)
        with zipfile.ZipFile(source) as package: files = {n: package.read(n) for n in package.namelist()}
        w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
        root = XML.fromstring(files['word/document.xml']); body = root.find('{' + w + '}body')
        block = XML.fromstring(('''<w:p xmlns:w="%s">
          <w:pPr><w:pPrChange w:id="20" w:author="Fixture"><w:pPr><w:sectPr/></w:pPr></w:pPrChange></w:pPr>
          <w:r><w:t xml:space="preserve">CURRENT VIEW: </w:t></w:r>
          <w:del w:id="1" w:author="Fixture"><w:r><w:delText>REMOVED TEXT</w:delText><w:delInstrText>INCLUDETEXT external</w:delInstrText></w:r></w:del>
          <w:ins w:id="2" w:author="Fixture"><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">CURRENT TEXT </w:t></w:r>
            <w:fldSimple w:instr="DATE"><w:r><w:t xml:space="preserve">LOCKED DATE </w:t></w:r></w:fldSimple></w:ins>
          <w:moveFrom w:id="3" w:author="Fixture"><w:r><w:t>OLD LOCATION</w:t></w:r></w:moveFrom>
          <w:moveTo w:id="4" w:author="Fixture"><w:r><w:t xml:space="preserve">MOVED TEXT </w:t></w:r></w:moveTo>
          <w:commentRangeStart w:id="1"/><w:r><w:t>COMMENT ANCHOR</w:t></w:r><w:commentRangeEnd w:id="1"/>
          <w:r><w:commentReference w:id="1"/></w:r>
        </w:p>''' % w).encode())
        body.insert(len(body)-1, block); files['word/document.xml'] = XML.tostring(root)
        files['word/comments.xml'] = ('''<w:comments xmlns:w="%s"><w:comment w:id="1" w:author="Fixture"><w:p><w:r><w:t>COMMENT MUST NOT BE BODY</w:t><w:instrText>COMMENT FIELD</w:instrText></w:r></w:p></w:comment></w:comments>''' % w).encode()
        rels = XML.fromstring(files['word/_rels/document.xml.rels'])
        XML.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
            Id='fixture-comments', Type=r+'/comments', Target='comments.xml')
        files['word/_rels/document.xml.rels'] = XML.tostring(rels)
        types = XML.fromstring(files['[Content_Types].xml'])
        XML.SubElement(types, '{http://schemas.openxmlformats.org/package/2006/content-types}Override',
            PartName='/word/comments.xml', ContentType='application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml')
        files['[Content_Types].xml'] = XML.tostring(types)
        with zipfile.ZipFile(source, 'w') as package:
            for key, value in files.items(): package.writestr(key, value)
        return source

    def test_current_revision_view_and_field_addresses_preserve_original_identity(self):
        from lxml import etree as XML
        with tempfile.TemporaryDirectory() as name:
            source = self.revision_fixture(Path(name)); before = source.read_bytes()
            def fail(reason): raise ValueError(reason)
            prepared, policy = renderer.prepare_document_copy(before, fail)
            with zipfile.ZipFile(io.BytesIO(prepared)) as package:
                data = package.read('word/document.xml')
                root = XML.fromstring(data); w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
                text = ''.join(n.text or '' for n in root.iter(w+'t'))
                self.assertIn('CURRENT VIEW: CURRENT TEXT LOCKED DATE MOVED TEXT COMMENT ANCHOR', text)
                for value in ('REMOVED TEXT', 'OLD LOCATION', 'COMMENT MUST NOT BE BODY', 'COMMENT FIELD'): self.assertNotIn(value.encode(), data + package.read('word/comments.xml'))
                self.assertFalse(any(n.tag in {w+k for k in ('ins','del','moveFrom','moveTo','commentReference','pPrChange','fldSimple')} for n in root.iter()))
            self.assertTrue(any('/w:ins/w:fldSimple' in f['structuralPath'] for f in policy['frozenFields']))
            self.assertTrue(any(v['component'] == 'comment' for v in policy['currentViewChanges']))
            self.assertEqual(source.read_bytes(), before)

    def test_structural_revision_exceptions_are_blocked_explicitly(self):
        from lxml import etree as XML
        for fragment in ('<w:rPr><w:del/></w:rPr>', '<w:trPr><w:del/></w:trPr>', '<w:tcPr><w:cellMerge/></w:tcPr>'):
            root = XML.fromstring(('<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+fragment+'</w:p>').encode())
            def fail(reason): raise ValueError(reason)
            with self.subTest(fragment=fragment), self.assertRaisesRegex(ValueError, 'writer_revision_structure_unverified'):
                renderer.select_current_document_view(root, 'word/document.xml', fail)

    def link_fixture(self, directory, misuse=False, field=False):
        from lxml import etree as XML
        source = build_fixture(directory)
        with zipfile.ZipFile(source) as package: files = {n: package.read(n) for n in package.namelist()}
        w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
        root = XML.fromstring(files['word/document.xml'])
        paragraph = next(root.iter('{' + w + '}p'))
        link = XML.SubElement(paragraph, '{' + w + '}hyperlink', {'{' + r + '}id': 'passive-link'})
        run = XML.SubElement(link, '{' + w + '}r')
        XML.SubElement(run, '{' + w + '}t').text = 'VISIBLE LINK TEXT'
        if misuse:
            next(root.iter('{http://schemas.openxmlformats.org/drawingml/2006/main}blip')).set('{' + r + '}link', 'passive-link')
        if field: XML.SubElement(run, '{' + w + '}instrText').text = 'INCLUDETEXT "https://invalid.example/field"'
        files['word/document.xml'] = XML.tostring(root)
        rels = XML.fromstring(files['word/_rels/document.xml.rels'])
        XML.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
            Id='passive-link', Type=r + '/hyperlink', TargetMode='External', Target='https://invalid.example/do-not-fetch')
        files['word/_rels/document.xml.rels'] = XML.tostring(rels)
        with zipfile.ZipFile(source, 'w') as package:
            for key, value in files.items(): package.writestr(key, value)
        return source

    def test_passive_word_links_are_removed_only_in_private_input(self):
        with tempfile.TemporaryDirectory() as name:
            source = self.link_fixture(Path(name)); original = source.read_bytes()
            def fail(reason): raise ValueError(reason)
            prepared, policy = renderer.prepare_document_copy(original, fail)
            with zipfile.ZipFile(io.BytesIO(original)) as package:
                with self.assertRaisesRegex(ValueError, 'office_external_reference'):
                    renderer.check_package(package, fail)  # PPTX/general protection unchanged.
            with zipfile.ZipFile(io.BytesIO(prepared)) as package:
                renderer.check_package(package, fail)
                self.assertIn(b'VISIBLE LINK TEXT', package.read('word/document.xml'))
                self.assertNotIn(b'passive-link', package.read('word/document.xml'))
                self.assertNotIn(b'https://invalid.example/', package.read('word/_rels/document.xml.rels'))
            self.assertEqual(policy['removedLinks'], [{'sourcePart': 'word/document.xml', 'relationshipId': 'passive-link', 'occurrences': 1}])
            self.assertEqual(source.read_bytes(), original)

    def test_hyperlink_relationship_cannot_disguise_active_content_or_field(self):
        for misuse, field, reason in [(True, False, 'writer_nonpassive_hyperlink_reference'), (False, True, 'writer_invalid_field_structure')]:
            with self.subTest(reason=reason), tempfile.TemporaryDirectory() as name:
                source = self.link_fixture(Path(name), misuse, field); original = source.read_bytes()
                def fail(code): raise ValueError(code)
                with self.assertRaisesRegex(ValueError, reason): renderer.prepare_document_copy(original, fail)
                self.assertEqual(source.read_bytes(), original)

    def field_fixture(self, directory):
        from lxml import etree as XML
        source = build_fixture(directory)
        with zipfile.ZipFile(source) as package: files = {n: package.read(n) for n in package.namelist()}
        w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        root = XML.fromstring(files['word/document.xml']); body = root.find('{' + w + '}body')
        block = XML.fromstring(('''<w:p xmlns:w="%s">
          <w:r><w:t xml:space="preserve">CACHED FIELDS: </w:t></w:r>
          <w:fldSimple w:instr='INCLUDETEXT "https://invalid.example/never-load"'>
            <w:r><w:rPr><w:b/></w:rPr><w:t>SAVED EXTERNAL TEXT</w:t></w:r>
          </w:fldSimple>
          <w:r><w:t xml:space="preserve"> / </w:t></w:r>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>
          <w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>77</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>
          <w:r><w:t xml:space="preserve"> / </w:t></w:r>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>IF 1 = 1</w:instrText></w:r>
          <w:r><w:fldChar w:fldCharType="separate"/></w:r>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>REF stored</w:instrText></w:r>
          <w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>NESTED SAVED</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>
          <w:r><w:fldChar w:fldCharType="end"/></w:r>
        </w:p>''' % w).encode())
        body.insert(len(body)-1, block); files['word/document.xml'] = XML.tostring(root)
        with zipfile.ZipFile(source, 'w') as package:
            for key, value in files.items(): package.writestr(key, value)
        return source

    def test_fields_keep_stored_results_and_style_without_executable_instructions(self):
        from lxml import etree as XML
        with tempfile.TemporaryDirectory() as name:
            source = self.field_fixture(Path(name)); original = source.read_bytes()
            def fail(reason): raise ValueError(reason)
            prepared, policy = renderer.prepare_document_copy(original, fail)
            w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
            with zipfile.ZipFile(io.BytesIO(prepared)) as package:
                data = package.read('word/document.xml'); root = XML.fromstring(data)
                text = ''.join(n.text or '' for n in root.iter(w + 't'))
                self.assertIn('CACHED FIELDS: SAVED EXTERNAL TEXT / 77 / NESTED SAVED', text)
                self.assertFalse(any(n.tag in {w + t for t in ('fldSimple', 'fldChar', 'instrText')} for n in root.iter()))
                self.assertNotIn(b'https://invalid.example/', data)
                saved = next(n for n in root.iter(w+'t') if n.text == 'SAVED EXTERNAL TEXT')
                self.assertIsNotNone(saved.getparent().find(w+'rPr').find(w+'b'))
            self.assertEqual(len(policy['frozenFields']), 4)
            self.assertEqual(source.read_bytes(), original)
            # A nested result used inside an outer instruction is not body text.
            root = XML.fromstring(('''<w:p xmlns:w="%s"><w:r>
              <w:fldChar w:fldCharType="begin"/><w:instrText>IF </w:instrText>
              <w:fldChar w:fldCharType="begin"/><w:instrText>REF code</w:instrText><w:fldChar w:fldCharType="separate"/>
              <w:t>HIDDEN INSTRUCTION VALUE</w:t><w:fldChar w:fldCharType="end"/>
              <w:fldChar w:fldCharType="separate"/><w:t>VISIBLE RESULT</w:t><w:fldChar w:fldCharType="end"/>
            </w:r></w:p>''' % w[1:-1]).encode())
            records = renderer.freeze_document_fields(root, 'word/document.xml', fail)
            self.assertEqual(''.join(n.text or '' for n in root.iter(w+'t')), 'VISIBLE RESULT')
            self.assertEqual(len(records), 2)

    def test_invalid_or_empty_field_results_are_not_silently_rendered(self):
        from lxml import etree as XML
        w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        cases = [('''<w:r><w:fldChar w:fldCharType="begin"/></w:r>''', 'writer_invalid_field_structure'),
                 ('''<w:r><w:fldChar w:fldCharType="end"/></w:r>''', 'writer_invalid_field_structure'),
                 ('''<w:fldSimple w:instr="PAGE"/>''', 'writer_field_result_missing'),
                 ('''<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="end"/></w:r>''', 'writer_field_result_missing')]
        for body, reason in cases:
            with self.subTest(body=body):
                root = XML.fromstring(('<w:p xmlns:w="'+w+'">'+body+'</w:p>').encode())
                def fail(code): raise ValueError(code)
                with self.assertRaisesRegex(ValueError, reason): renderer.freeze_document_fields(root, 'word/document.xml', fail)
        # A field cannot borrow its result/end from a different note story.
        root = XML.fromstring(('''<w:footnotes xmlns:w="%s"><w:footnote w:id="1"><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p></w:footnote>
          <w:footnote w:id="2"><w:p><w:r><w:fldChar w:fldCharType="separate"/><w:t>WRONG STORY</w:t><w:fldChar w:fldCharType="end"/></w:r></w:p></w:footnote></w:footnotes>''' % w).encode())
        with self.assertRaisesRegex(ValueError, 'writer_invalid_field_structure'):
            renderer.freeze_document_fields(root, 'word/footnotes.xml', fail)

    def test_external_relationship_is_rejected_before_conversion(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name); source = build_fixture(directory)
            with zipfile.ZipFile(source) as package: files = {n: package.read(n) for n in package.namelist()}
            from lxml import etree as XML
            rels = XML.fromstring(files['word/_rels/document.xml.rels'])
            XML.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                Id='external', Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', TargetMode='External', Target='https://invalid.example/image.png')
            files['word/_rels/document.xml.rels'] = XML.tostring(rels)
            with zipfile.ZipFile(source, 'w') as package:
                for key, value in files.items(): package.writestr(key, value)
            before = source.read_bytes()
            def fail(reason): raise ValueError(reason)
            with patch.object(renderer, 'find_soffice', return_value=Path('fixture-soffice')), patch.object(renderer, 'run_office', return_value=subprocess.CompletedProcess([], 0, 'LibreOffice 26.8.0.3\n', '')) as run:
                instance = renderer.DocumentRenderer(directory, fail)
                with self.assertRaisesRegex(ValueError, 'office_external_reference'): instance.render(source, directory)
                self.assertEqual(run.call_count, 1)  # Version lookup only.
                self.assertEqual(source.read_bytes(), before)

    def test_private_copy_provenance_and_no_stale_output_reuse(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name); source = build_fixture(directory); original = source.read_bytes()
            calls = []
            def fail(reason): raise ValueError(reason)
            def run(exe, args, timeout, fail, prefix):
                calls.append(args)
                if '--version' in args: return subprocess.CompletedProcess(args, 0, 'LibreOffice 26.8.0.3\n', '')
                copied = Path(args[-1]); self.assertNotEqual(copied, source)
                self.assertEqual(copied.read_bytes(), original)
                self.assertTrue(args[args.index('--convert-to') + 1].startswith('pdf:writer_pdf_Export:'))
                output = Path(args[args.index('--outdir') + 1]) / 'source.pdf'
                writer = PdfWriter(); writer.add_blank_page(612, 792); writer.add_blank_page(792, 612)
                writer.write(output)
                return subprocess.CompletedProcess(args, 0, '', '')
            fonts = {'files': [], 'unavailableRoots': [], 'platform': 'fixture'}
            environment = {'sha256': 'fixture'}
            with patch.object(renderer, 'find_soffice', return_value=Path('fixture-soffice')), patch.object(renderer, 'run_office', side_effect=run), patch.object(renderer, 'document_font_environment', return_value=fonts), patch.object(renderer, 'document_renderer_environment', return_value=environment), patch.object(renderer, 'prepare_theme_copy', side_effect=AssertionError('Impress font patch must not run')):
                instance = renderer.DocumentRenderer(directory, fail)
                report = instance.render(source, directory)
                self.assertEqual(report['mappingStatus'], 'unresolved'); self.assertFalse(report['visualVerified'])
                self.assertEqual([p['widthPoints'] for p in report['pages']], [612, 792])
                self.assertEqual(source.read_bytes(), original)
                self.assertTrue(Path(report['path']).is_file()); json.dumps(report)
                self.assertFalse(any(directory.glob('writer-*/')))
                def empty(*args, **kwargs): return subprocess.CompletedProcess([], 0, '', '')
                with patch.object(renderer, 'run_office', side_effect=empty):
                    with self.assertRaisesRegex(ValueError, 'writer_render_failed'): instance.render(source, directory)
                self.assertTrue(Path(report['path']).is_file())
                with patch.object(renderer, 'document_font_environment', side_effect=[fonts, {**fonts, 'platform': 'changed'}]):
                    with self.assertRaisesRegex(ValueError, 'writer_fonts_changed'): instance.render(source, directory)
                with patch.object(renderer, 'document_renderer_environment', side_effect=[environment, {'sha256': 'changed'}]):
                    with self.assertRaisesRegex(ValueError, 'writer_environment_changed'): instance.render(source, directory)


if __name__ == '__main__': unittest.main()
