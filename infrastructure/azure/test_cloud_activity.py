import copy
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from cloud_release_activity import apply_activity
from cloud_release_contract import ACTIVITY_HELPERS, ReleaseError, validate_activity
from cloud_release_candidate import copy_candidate_helpers


class NativeActivityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.node = shutil.which('node')
        if not self.node: self.skipTest('Existing Node required')
        for name in ACTIVITY_HELPERS['codex']:
            (self.folder / name).write_text("exports.patch=s=>s+'\\n// reviewed activity';", encoding='utf-8')
        self.component = {'id': 'codex', 'version': '26.1002.51308'}
        self.files = {'out/extension.js': (b'exports.activate=()=>{};', 0o644),
                      'unchanged.txt': (b'original', 0o644)}

    def prepare(self, **kwargs):
        return apply_activity(self.component, self.files, self.folder, self.node, **kwargs)

    def test_exact_replay_preserves_input_and_unrelated_files(self):
        before = copy.deepcopy(self.files)
        result, receipt = self.prepare()
        self.assertEqual(self.files, before)
        self.assertEqual(result['unchanged.txt'], before['unchanged.txt'])
        self.assertEqual(self.prepare(expected=receipt), (result, receipt))
        component = {**self.component, 'nativeActivity': receipt, 'files': [
            {'path': p, 'sha256': hashlib.sha256(data).hexdigest()} for p, (data, _) in result.items()]}
        validate_activity(component)
        component['files'][0]['sha256'] = '0' * 64
        with self.assertRaisesRegex(ReleaseError, 'native_activity_files'): validate_activity(component)

    def test_updated_codex_version_keeps_exact_native_activity_receipt(self):
        self.component['version'] = '26.1117.41037'
        result, receipt = self.prepare()
        component = {**self.component, 'nativeActivity': receipt, 'files': [
            {'path': p, 'sha256': hashlib.sha256(data).hexdigest()} for p, (data, _) in result.items()]}
        validate_activity(component)
        self.component['version'] = '26.1117.41038'
        with self.assertRaisesRegex(ReleaseError, 'native_activity_version'): self.prepare()

    def test_dependency_and_input_drift_cannot_replay_signed_receipt(self):
        _, receipt = self.prepare()
        helper = self.folder / 'cloud-funding-admission.cjs'
        prior = helper.read_bytes()
        helper.write_bytes(prior + b'\n// changed dependency')
        with self.assertRaisesRegex(ReleaseError, 'helper_mismatch'): self.prepare(expected=receipt)
        helper.write_bytes(prior)
        self.files['out/extension.js'] = (b'exports.activate=()=>42;', 0o644)
        with self.assertRaisesRegex(ReleaseError, 'receipt_mismatch'): self.prepare(expected=receipt)

    def test_missing_file_unsupported_version_and_invalid_output_fail_closed(self):
        self.component['version'] = 'unreviewed'
        with self.assertRaisesRegex(ReleaseError, 'native_activity_version'): self.prepare()
        self.component['version'] = '26.1002.51308'
        source = self.files.pop('out/extension.js')
        with self.assertRaisesRegex(ReleaseError, 'file_missing'): self.prepare()
        self.files['out/extension.js'] = source
        (self.folder / 'cloud-codex-activity.cjs').write_text("exports.patch=()=>'{';", encoding='utf-8')
        with self.assertRaisesRegex(ReleaseError, 'native_activity_syntax'): self.prepare()

    def test_signed_inventory_cannot_omit_or_duplicate_native_surfaces(self):
        result, receipt = self.prepare()
        component = {**self.component, 'nativeActivity': receipt, 'files': [
            {'path': p, 'sha256': hashlib.sha256(data).hexdigest()} for p, (data, _) in result.items()]}
        for change in [lambda r: r['files'].clear(), lambda r: r['files'].append(r['files'][0]),
                       lambda r: r['helpers'].pop('cloud-funding-admission.cjs'),
                       lambda r: r['files'][0].update(path='../unexpected')]:
            value = copy.deepcopy(component); change(value['nativeActivity'])
            with self.assertRaises(ReleaseError): validate_activity(value)

    def test_real_helpers_load_without_the_development_repository(self):
        destination = self.folder / 'standalone'; destination.mkdir()
        copy_candidate_helpers(Path(__file__).parent, destination, activity=True)
        canonical = Path(__file__).resolve().parents[2] / 'src/gateway/cloudFundingReader.js'
        self.assertEqual((destination / 'cloud-funding-admission.cjs').read_bytes(), canonical.read_bytes())
        self.assertNotIn(b"require('../../src/", (destination / 'cloud-funding-admission.cjs').read_bytes())
        script = "for(const name of ['cloud-codex-activity.cjs','cloud-claude-activity.cjs','cloud-claude-funding.cjs']){const m=require(require('path').join(process.argv[1],name));if(typeof m.patch!=='function')throw Error('missing adapter');}"
        result = subprocess.run([self.node, '-e', script, str(destination)], cwd=self.folder,
                                capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr.decode('utf-8', 'replace'))


if __name__ == '__main__': unittest.main()
