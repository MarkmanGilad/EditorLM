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


class RegistrationDiagnosticTests(unittest.TestCase):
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
