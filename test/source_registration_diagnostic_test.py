"""Registration races reject OCR before modifying the current registry."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))
from source_state import empty_source_registry, create_source_lifecycle
from project_layout import local_io_root
from registry_state import file_fingerprint


class RegistrationDiagnosticTests(unittest.TestCase):
    def test_long_csv_uses_bounded_unique_directories_and_keeps_original_names(self):
        with tempfile.TemporaryDirectory(dir=local_io_root(Path(tempfile.gettempdir()).resolve())) as directory:
            root = Path(directory)
            regular = Path(tempfile.gettempdir()).resolve() / root.name
            (root / 'sources').mkdir()
            (root / '.editorlm/state').mkdir(parents=True)
            registry = empty_source_registry()
            state = root / '.editorlm/state/source-registry.json'
            names = ['sources/' + 'x' * 246 + suffix + '.csv' for suffix in ('a', 'b')]
            for name in names:
                (root / name).write_text('key,description\n1,שלום\n', encoding='utf-8')
                sha = file_fingerprint(root / name)
                registry['sources'][name] = dict(create_source_lifecycle(sha), sourceSha256=sha,
                    format='csv', lastAttempt=dict(at='2026-12-13T00:00:00Z', outcome='review-required'))
            state.write_text(json.dumps(registry), encoding='utf-8')
            parents = set()
            for name in names:
                run = subprocess.run([sys.executable, '-B', str(TOOLS / 'extract-source.py'),
                    '--project-root', str(regular), '--source', name], capture_output=True, timeout=45)
                self.assertEqual(run.returncode, 0, run.stderr[-1000:])
                record = json.loads(state.read_text(encoding='utf-8'))['sources'][name]
                processed = record['lastProcessed']
                self.assertEqual(file_fingerprint(root / name), processed['sourceSha256'])
                self.assertIn('שלום', (root / processed['parsedTextPath']).read_text(encoding='utf-8'))
                pointer = processed['locationMapPath']
                self.assertTrue(pointer.startswith('.editorlm/processed/'))
                self.assertEqual(json.loads((root / pointer).read_text(encoding='utf-8'))['sourcePath'], name)
                parents.add(Path(pointer).parent.name)
            self.assertEqual(len(parents), 2)
            self.assertTrue(all(len(p) <= 255 for p in parents))

    def test_missing_and_changed_registration_emit_stable_code_without_writing_state(self):
        for registered in (False, True):
            for complete in (False, True):
                with self.subTest(registered=registered, complete=complete), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    (root / 'sources').mkdir()
                    (root / '.editorlm/state').mkdir(parents=True)
                    (root / '.editorlm/state/project-settings.json').write_text('{"layoutVersion":2}', encoding='utf-8')
                    (root / 'sources/test.pdf').write_bytes(b'Current version; should fail before PDF decoding or OCR.')
                    registry = empty_source_registry()
                    if registered:
                        registry['sources']['sources/test.pdf'] = dict(create_source_lifecycle('a' * 64),
                            sourceSha256='a' * 64, format='pdf', lastAttempt=dict(at='2026-09-19T00:00:00Z', outcome='review-required'))
                    state = root / '.editorlm/state/source-registry.json'
                    state.write_text(json.dumps(registry), encoding='utf-8')
                    before = state.read_bytes()
                    args = [sys.executable, '-B', str(TOOLS / 'ocr-source.py'), '--project-root', str(root), '--source', 'sources/test.pdf']
                    if complete: args.append('--complete-review')
                    result = subprocess.run(args, capture_output=True, text=True, encoding='utf-8')
                    self.assertEqual(result.returncode, 1)
                    self.assertTrue(result.stderr.startswith('EDITORLM_DIAGNOSTIC source_registration_pending\n'), result.stderr)
                    self.assertNotIn('Traceback', result.stderr)
                    self.assertEqual(state.read_bytes(), before)
                    self.assertFalse((root / '.editorlm/state/processing-log.jsonl').exists())


if __name__ == '__main__': unittest.main()
