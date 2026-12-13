"""Publication safety for automatic MSG conversion; synthetic projects only."""
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))
from registry_state import atomic_json, file_fingerprint
from source_state import create_source_lifecycle, empty_source_registry, source_revision
spec = importlib.util.spec_from_file_location('convert_msg', TOOLS / 'convert-msg.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ConversionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        (self.root / 'sources').mkdir()
        (self.root / '.editorlm/state').mkdir(parents=True)
        (self.root / '.editorlm/state/project-settings.json').write_text('{"layoutVersion":2}')
        self.source = 'sources/מייל בדיקה.MSG'
        self.original = self.root / self.source
        self.original.write_bytes(b'synthetic message for publication safety')
        self.original_bytes = self.original.read_bytes()
        self.output = self.root / 'sources/מייל בדיקה.msg-export'
        record = create_source_lifecycle(file_fingerprint(self.original))
        record['sourceSha256'] = file_fingerprint(self.original)
        self.operation = dict(**source_revision(record), operationId='msg-test', ownerId='test-owner', ownerPid=os.getpid(),
                              startedAt='2026-10-13T00:00:00Z', heartbeatAt='2026-10-13T00:00:00Z')
        record['activeOperations'] = dict(extraction=self.operation.copy())
        self.registry = empty_source_registry()
        self.registry['sources'][self.source] = record
        self.save()

    def save(self):
        atomic_json(self.root / '.editorlm/state/source-registry.json', self.registry)

    def tearDown(self):
        self.temp.cleanup()

    def converter(self, source, output, original_name):
        self.assertEqual(source.read_bytes(), self.original_bytes)
        self.assertEqual(original_name, Path(self.source).name)
        (output / 'attachments').mkdir(parents=True)
        (output / 'email.md').write_text('# הודעה\n\n[צרופה](attachments/0001-file.txt)', encoding='utf-8')
        (output / 'attachments/0001-file.txt').write_text('attachment 17.5%')

    def run_conversion(self, converter=None):
        return module.convert(self.root, self.source, self.operation, converter or self.converter)

    def test_body_attachments_and_original_are_all_retained(self):
        receipt = self.run_conversion()
        self.assertFalse(self.original.exists())
        self.assertEqual((self.root / receipt['archive']).read_bytes(), self.original_bytes)
        self.assertEqual(module.inventory(self.output), receipt['files'])
        self.assertEqual(len(receipt['files']), 2)
        self.assertEqual(list((self.root / '.editorlm/tmp/msg-conversion').iterdir()), [])

    def test_existing_folder_or_user_edit_is_never_overwritten(self):
        self.output.mkdir()
        (self.output / 'email.md').write_text('user content')
        with self.assertRaisesRegex(module.ConversionError, 'msg_conversion_conflict'): self.run_conversion()
        self.assertEqual((self.output / 'email.md').read_text(), 'user content')
        self.assertEqual(self.original.read_bytes(), self.original_bytes)

    def test_invalid_conversion_retains_original(self):
        def invalid(source, output, name): output.mkdir()
        with self.assertRaisesRegex(module.ConversionError, 'msg_conversion_invalid'): self.run_conversion(invalid)
        self.assertFalse(self.output.exists())
        self.assertEqual(self.original.read_bytes(), self.original_bytes)

    def test_source_change_and_superseded_worker_cannot_publish(self):
        def changed(*args):
            self.converter(*args)
            self.original.write_bytes(b'new content')
        with self.assertRaisesRegex(module.ConversionError, 'msg_conversion_changed'): self.run_conversion(changed)
        self.assertFalse(self.output.exists())
        self.assertEqual(self.original.read_bytes(), b'new content')
        self.original.write_bytes(self.original_bytes)
        def superseded(*args):
            self.converter(*args)
            self.registry['sources'][self.source]['activeOperations']['extraction']['operationId'] = 'replacement'
            self.save()
        with self.assertRaisesRegex(ValueError, 'ownership changed'): self.run_conversion(superseded)
        self.assertFalse(self.output.exists())

    def interrupt(self, partial=False):
        original_link, original_unlink = os.link, Path.unlink
        def link(source, target, *args, **kwargs):
            if partial and Path(target) == module.local_io_root(self.output) / 'email.md': raise OSError('synthetic interruption')
            return original_link(source, target, *args, **kwargs)
        def unlink(target, *args, **kwargs):
            if not partial and target == module.local_io_root(self.original): raise OSError('synthetic interruption')
            return original_unlink(target, *args, **kwargs)
        with patch.object(os, 'link', link), patch.object(Path, 'unlink', unlink):
            with self.assertRaisesRegex(OSError, 'synthetic interruption'): self.run_conversion()
        self.assertTrue(self.original.exists())

    def test_partial_publication_resumes_from_its_own_receipt(self):
        self.interrupt(partial=True)
        receipt = self.run_conversion()
        self.assertEqual(module.inventory(self.output), receipt['files'])
        self.assertFalse(self.original.exists())

    def test_complete_publication_resumes_without_reconversion(self):
        self.interrupt()
        self.run_conversion(lambda *args: self.fail('must reuse output'))
        self.assertFalse(self.original.exists())

    def test_long_message_path_preserves_original_body_and_attachment(self):
        base = module.local_io_root(self.root)
        with tempfile.TemporaryDirectory(dir=base / 'sources') as folder:
            deep = Path(folder) / ('a' * 110) / ('b' * 110)
            deep.mkdir(parents=True)
            original = deep / self.original.name
            self.original.rename(original)
            name = original.relative_to(base).as_posix()
            self.registry['sources'][name] = self.registry['sources'].pop(self.source)
            self.source = name
            self.save()
            self.assertGreater(len(str(original)), 260)
            receipt = self.run_conversion()
            self.assertEqual(receipt['output'], name[:-4] + '.msg-export')
            self.assertEqual((base / receipt['archive']).read_bytes(), self.original_bytes)
            self.assertEqual(module.inventory(base / receipt['output']), receipt['files'])
            self.assertEqual((base / receipt['output'] / 'attachments/0001-file.txt').read_text(), 'attachment 17.5%')
            self.assertFalse(original.exists())

    def test_user_edit_after_interruption_is_preserved(self):
        self.interrupt()
        (self.output / 'email.md').write_text('user edit')
        with self.assertRaisesRegex(module.ConversionError, 'msg_conversion_conflict'): self.run_conversion()
        self.assertTrue(self.original.exists())
        self.assertEqual((self.output / 'email.md').read_text(), 'user edit')

    def test_archive_tampering_cannot_remove_original(self):
        self.interrupt()
        next((self.root / '.editorlm/excluded/msg-originals').glob('*/original.msg')).write_bytes(b'changed')
        with self.assertRaisesRegex(module.ConversionError, 'msg_conversion_archive_changed'): self.run_conversion()
        self.assertTrue(self.original.exists())

    def test_reserved_paths_and_recursive_depth_are_rejected(self):
        for source in ['sources/starter/a.msg', 'sources/examples/a.msg', 'sources/templates/a.msg', '../a.msg', 'work/a.msg',
                       'sources/a.txt', 'sources/' + 'a.msg-export/attachments/' * 5 + 'a.msg']:
            with self.subTest(source=source), self.assertRaises((ValueError, module.ConversionError)):
                module.convert(self.root, source, self.operation, self.converter)


if __name__ == '__main__': unittest.main()
