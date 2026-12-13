"""DOC replacement safety and recovery tests; only disposable synthetic projects."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))
from docx import Document
from registry_state import atomic_json, file_fingerprint
from source_state import create_source_lifecycle, empty_source_registry, source_revision
spec = importlib.util.spec_from_file_location('convert_doc', TOOLS / 'convert-doc.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ConversionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        (self.root / 'sources').mkdir()
        (self.root / '.editorlm/state').mkdir(parents=True)
        (self.root / '.editorlm/state/project-settings.json').write_text('{"layoutVersion":2}')
        self.source = 'sources/טבלת בדיקה.DOC'
        self.original = self.root / self.source
        self.original.write_bytes(b'Synthetic binary DOC input for publication tests')
        self.original_bytes = self.original.read_bytes()
        self.output = self.original.with_suffix('.docx')
        record = create_source_lifecycle(file_fingerprint(self.original))
        record['sourceSha256'] = file_fingerprint(self.original)
        self.operation = dict(**source_revision(record), operationId='operation-test', ownerId='test-owner', ownerPid=os.getpid(),
                              startedAt='2026-10-12T00:00:00Z', heartbeatAt='2026-10-12T00:00:00Z')
        record['activeOperations'] = dict(extraction=self.operation.copy())
        self.registry = empty_source_registry()
        self.registry['sources'][self.source] = record
        self.save_registry()

    def tearDown(self):
        self.temp.cleanup()

    def save_registry(self):
        atomic_json(self.root / '.editorlm/state/source-registry.json', self.registry)

    def converter(self, source, output, profile):
        self.assertEqual(source.read_bytes(), self.original_bytes)
        document = Document()
        document.add_paragraph('טקסט English -125.75')
        table = document.add_table(rows=3, cols=3)
        table.cell(0, 0).text = 'כותרת'
        table.cell(0, 0).merge(table.cell(0, 2))
        table.cell(1, 0).text = '17.5%'
        table.cell(1, 0).merge(table.cell(2, 0))
        table.cell(1, 1).text = 'שורה א\nשורה ב'
        table.cell(2, 2).text = 'END-TABLE'
        result = output / 'original.docx'
        document.save(result)
        return result

    def run_conversion(self, converter=None):
        return module.convert(self.root, self.source, self.operation, converter or self.converter)

    def test_success_preserves_original_and_tables(self):
        receipt = self.run_conversion()
        self.assertFalse(self.original.exists())
        self.assertEqual((self.root / receipt['archive']).read_bytes(), self.original_bytes)
        self.assertEqual(file_fingerprint(self.output), receipt['outputSha256'])
        table = Document(self.output).tables[0]
        self.assertEqual(len(table.rows), 3)
        self.assertEqual(table.cell(1, 1).text, 'שורה א\nשורה ב')
        self.assertEqual(table.cell(2, 0).text, '17.5%')
        self.assertEqual(table.cell(2, 1).text, '')
        self.assertEqual(len(list((self.root / '.editorlm/tmp/doc-conversion').iterdir())), 0)

    def test_long_doc_keeps_archive_and_publication_on_the_project_volume(self):
        base = module.local_io_root(self.root)
        with tempfile.TemporaryDirectory(dir=base / 'sources') as folder, tempfile.TemporaryDirectory() as scratch:
            deep = Path(folder) / ('a' * 110) / ('b' * 110)
            deep.mkdir(parents=True)
            original = deep / self.original.name
            self.original.rename(original)
            name = original.relative_to(base).as_posix()
            self.registry['sources'][name] = self.registry['sources'].pop(self.source)
            self.save_registry()
            self.assertGreater(len(str(original)), 260)
            with patch.object(module, 'office_profile_root', return_value=Path(scratch)), \
                 patch.object(module, 'convert_in_office', side_effect=self.converter) as office:
                receipt = module.convert(self.root, name, self.operation)
            self.assertEqual(office.call_args.args[0].parent.parent, Path(scratch))
            self.assertFalse(list(Path(scratch).iterdir()))
            self.assertEqual(receipt['output'], name[:-4] + '.docx')
            self.assertEqual((base / receipt['archive']).read_bytes(), self.original_bytes)
            self.assertEqual(file_fingerprint(base / receipt['output']), receipt['outputSha256'])
            self.assertFalse(original.exists())

    def test_no_overwrite_even_if_existing_docx_is_valid(self):
        self.output.write_bytes(b'user-authored DOCX')
        with self.assertRaisesRegex(module.ConversionError, 'doc_conversion_conflict'):
            self.run_conversion()
        self.assertEqual(self.output.read_bytes(), b'user-authored DOCX')
        self.assertEqual(self.original.read_bytes(), self.original_bytes)

    def test_converter_error_or_invalid_output_retains_original(self):
        def failing(*args):
            module.fail('doc_conversion_render_failed')
        def invalid(source, output, profile):
            result = output / 'original.docx'; result.write_bytes(b'not a DOCX'); return result
        for converter in (failing, invalid):
            with self.assertRaises(module.ConversionError): self.run_conversion(converter)
            self.assertEqual(self.original.read_bytes(), self.original_bytes)
            self.assertFalse(self.output.exists())

    def test_changed_source_during_conversion_is_never_removed(self):
        def changing(*args):
            result = self.converter(*args)
            self.original.write_bytes(b'new user edit')
            return result
        with self.assertRaisesRegex(module.ConversionError, 'doc_conversion_changed'): self.run_conversion(changing)
        self.assertEqual(self.original.read_bytes(), b'new user edit')
        self.assertFalse(self.output.exists())

    def test_superseded_operation_cannot_publish(self):
        def superseding(*args):
            result = self.converter(*args)
            self.registry['sources'][self.source]['activeOperations']['extraction']['operationId'] = 'replacement'
            self.save_registry()
            return result
        with self.assertRaisesRegex(ValueError, 'ownership changed'): self.run_conversion(superseding)
        self.assertEqual(self.original.read_bytes(), self.original_bytes)
        self.assertFalse(self.output.exists())

    def interrupted(self):
        original_unlink = Path.unlink
        def crash(path, *args, **kwargs):
            if path == module.local_io_root(self.original): raise OSError('simulated interruption before source removal')
            return original_unlink(path, *args, **kwargs)
        with patch.object(Path, 'unlink', crash):
            with self.assertRaisesRegex(OSError, 'simulated interruption'): self.run_conversion()
        self.assertTrue(self.output.exists())
        self.assertTrue(self.original.exists())

    def test_interruption_after_publication_resumes_without_reconversion(self):
        self.interrupted()
        output_bytes = self.output.read_bytes()
        receipt = self.run_conversion(lambda *args: self.fail('Must reuse committed output'))
        self.assertFalse(self.original.exists())
        self.assertEqual(self.output.read_bytes(), output_bytes)
        self.assertEqual((self.root / receipt['archive']).read_bytes(), self.original_bytes)

    def test_user_edit_after_interruption_is_preserved(self):
        self.interrupted()
        self.output.write_bytes(b'edited by user')
        with self.assertRaisesRegex(module.ConversionError, 'doc_conversion_conflict'): self.run_conversion()
        self.assertEqual(self.output.read_bytes(), b'edited by user')
        self.assertEqual(self.original.read_bytes(), self.original_bytes)

    def test_archive_tampering_prevents_source_removal(self):
        self.interrupted()
        archive = next((self.root / '.editorlm/excluded/doc-originals').glob('*/original.doc'))
        archive.write_bytes(b'changed')
        with self.assertRaisesRegex(module.ConversionError, 'doc_conversion_archive_changed'): self.run_conversion()
        self.assertTrue(self.original.exists())

    def test_case_collision_is_preserved(self):
        target = self.original.with_suffix('.DOCX')
        target.write_bytes(b'another source')
        with self.assertRaisesRegex(module.ConversionError, 'doc_conversion_conflict'): self.run_conversion()
        self.assertEqual(target.read_bytes(), b'another source')
        self.assertTrue(self.original.exists())

    def test_reserved_and_non_doc_paths_are_rejected(self):
        for source in ('sources/starter/test.doc', 'sources/examples/test.doc', 'sources/templates/test.doc',
                       'sources/excluded/test.doc', '../escape.doc', 'work/test.doc', 'sources/test.docx'):
            with self.subTest(source=source), self.assertRaises((ValueError, module.ConversionError)):
                module.convert(self.root, source, self.operation, self.converter)

    def test_renderer_profile_disables_macros_and_link_updates(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve(); source = root / 'input.doc'; source.write_bytes(b'fixture')
            def run(exe, args, timeout, fail, prefix):
                profile = (root / 'profile/user/registrymodifications.xcu').read_text()
                self.assertIn('MacroSecurityLevel', profile); self.assertIn('<value>3</value>', profile)
                self.assertIn('Content/Update', profile); self.assertIn('<value>0</value>', profile)
                self.assertLess(timeout, 120)
                Document().save(root / 'input.docx')
            with patch.object(module, 'find_soffice', return_value=Path('/existing/soffice')), patch.object(module, 'run_office', side_effect=run):
                module.convert_copy(source, root, root / 'profile')


if __name__ == '__main__': unittest.main()
