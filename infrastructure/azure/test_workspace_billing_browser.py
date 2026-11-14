"""Synthetic image build, exercising the real paired JS preparer and tar writer.

No installed product, provider, user project, download or live image is used.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest import mock

import cloud_markdown_preview as markdown_preview

spec = importlib.util.spec_from_file_location('workspace_bundle', Path(__file__).with_name('build-workspace-bundle.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class BrowserImageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        # Browser tests exercise the real browser transformation independently;
        # the native-agent cases below restore and exercise its real preparer.
        self.agent_prepare_patch = mock.patch.object(builder, 'prepare_credit_agents', return_value={})
        self.agent_prepare_patch.start()
        self.addCleanup(self.agent_prepare_patch.stop)
        self.repo, self.assets = self.root / 'repo', self.root / 'assets'
        self.source = self.assets / 'code-server-4.140.0-linux-amd64'
        self.app = self.source / 'lib/vscode'
        preview = ('class Preview{#T;open(t){return this.#x(t)}'
                   'async#x(t){if(Xe.workspace.getConfiguration("markdown",this.resource))return;}}'
                   'function normalize(t,n){t.normalizeLink=r=>{try{return n(r)}catch{return r}}}'
                   'function render(c,l){c.attrSet("data-href",l)}')
        self.write(self.assets / self.source.name / markdown_preview.BUNDLE.removeprefix('code-server/'), preview)
        builds = mock.patch.dict(markdown_preview.BUILDS, {self.sha(preview): ('Xe', '#T')})
        builds.start()
        self.addCleanup(builds.stop)
        self.output = self.repo / '.test-runtime/synthetic-image.tar.gz'
        self.before = {}
        self.write(self.app / 'product.json', json.dumps({'commit': 'ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf'}))
        self.js = ('qe.registerCommand("_workbench.revertAllDirty",()=>{});'
                   'class Webview{constructor(){this._register(this.on("did-keydown",g=>{}));}'
                   'init(){const r={};let a=new URLSearchParams(r).toString();this.perfMark("init/set-src"),this.element.setAttribute("src",a);return a;}}'
                   'class Dialog{async showOpenDialog(e={}){this.trueHome=await this.getUserHome(!0);let t=this.getOptions(e);return t}'
                   'async showModalOnStart(){}};Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,title:0});'
                   'function visibility(e){this.headerContainer.classList.toggle("actions-always-visible",e);}'
                   'function hover(l,c){if(c.appendChild(l),this._hover.contentsDomNode.appendChild(c),false){}}'
                   'class Badge{appendCSSRules(o){Array.isArray(this.data)?this._appendForMany(this.data,o):this._appendForOne(this.data,o);}}')
        self.shell = '<script src="workbench.js?editorlmRtl=' + self.sha(self.js) + '"></script>'
        native_webview = json.loads((Path(__file__).parents[2] / 'test/fixtures/cloudWebviewBootstrap.json').read_text(encoding='utf-8'))
        script = ('const disableServiceWorker=true;\n' + native_webview['bootstrap']
                  + "\n\t\t/**\n\t\t *  @type {import('../webviewMessages').WebviewHostMessaging}\n\t\t */\n"
                  + 'function nativeFrameFixture(){' + native_webview['frameBootstrap'] + '}\n'
                  + '\nconst hostMessaging = new class HostMessaging {};'
                  "function hook(){contentWindow.addEventListener('click', handleInnerClick);}"
                  'Promise.resolve().then(()=>{hostMessaging.signalReady();});\n')
        import base64
        csp = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
        self.preload = '<meta content="script-src \'sha256-' + csp + '\'"><script async type="module">' + script + '</script>'
        self.workbench = self.app / 'out/vs/code/browser/workbench/workbench.js'
        self.write(self.workbench, self.js)
        self.write(self.workbench.with_suffix('.html'), self.shell)
        self.prepath = self.app / 'out/vs/workbench/contrib/webview/browser/pre/index.html'
        self.write(self.prepath, self.preload)
        self.write(self.prepath.with_name('service-worker.js'), native_webview['worker'])
        self.write(self.app / 'editorlm-cloud-rtl.json', json.dumps({'version': 1, 'files': {
            'workbench.js': {'original': 'historical', 'patched': self.sha(self.js)},
            'workbench.html': {'original': 'historical', 'patched': self.sha(self.shell)},
        }}))
        for name in ['python-3.12.10', 'ocr', 'pandoc-3.10.2', 'libreoffice-26.8.0', 'chromium-155.0.8059.39']:
            self.write(self.assets / 'home/.local/share/EditorLM/runtime' / name / 'synthetic.txt', name)
        extension_paths = [
            (self.assets / 'development-extension-cfbe4109', 'editorlm.editorlm'),
            (self.repo / '.test-runtime/cloud-editor-poc-20261007/codex-linux-26.1002.51308/extension', 'openai.chatgpt'),
            (self.assets / 'extensions/anthropic.claude-code-2.1.292', 'anthropic.claude-code'),
            (self.assets / 'development-extensions/editorlm.email-reader-0.2.7', 'editorlm.email-reader'),
            (self.assets / 'extensions/editorlm.office-open-xml-viewer-0.86.5', 'editorlm.office-open-xml-viewer'),
            (self.assets / 'development-extensions/editorlm.rtf-markdown-editor-3.3.8-development', 'editorlm.rtf-markdown-editor'),
            (self.repo / 'vendor/copilot-rtl', 'editorlm.copilot-rtl'),
            (self.assets / 'development-extensions/pdconsec.vscode-print-1.6.0', 'pdconsec.vscode-print'),
        ]
        for folder, identity in extension_paths:
            publisher, name = identity.split('.')
            self.write(folder / 'package.json', json.dumps({'publisher': publisher, 'name': name, 'version': '0.0.0'}))
        self.write(self.repo / 'package.json', json.dumps({'version': '2.6.48'}))
        self.write(self.repo / 'out/src/synthetic.js', '// synthetic compiled core')
        self.write(self.repo / 'src/gateway/cloudFundingReader.js', '// synthetic funding reader')
        self.write(self.repo / 'resources/synthetic.txt', 'synthetic managed asset')
        for name in ['cloud-folder-picker.cjs', 'cloud-project-titlebar.cjs', 'cloud-source-hover.cjs',
                     'cloud-documents-trust.cjs', 'cloud-codex-login.cjs', 'cloud-claude-login.cjs', 'cloud-claude-activity.cjs', 'cloud-claude-funding.cjs', 'cloud-codex-activity.cjs', 'cloud-funding-admission.cjs',
                     'install-cloud-codex-update.py', 'codex-cloud-release.json', 'cloud-agent-update.cjs']:
            self.write(self.repo / 'infrastructure/azure' / name, 'synthetic provision asset')
        self.write(self.repo / 'infrastructure/azure/cloud-idle-activity.cjs',
                   Path(__file__).with_name('cloud-idle-activity.cjs').read_text(encoding='utf-8'))
        for name in ['cloud-folder-picker.cjs', 'cloud-project-titlebar.cjs', 'cloud-source-hover.cjs', 'cloud-source-spinner.cjs', 'cloud-documents-trust.cjs']:
            self.write(self.repo / 'infrastructure/azure' / name, Path(__file__).with_name(name).read_text(encoding='utf-8'))
        self.before = {str(p): p.read_bytes() for p in self.assets.rglob('*') if p.is_file()}

    @staticmethod
    def sha(text):
        return hashlib.sha256(text.encode()).hexdigest()

    @staticmethod
    def write(path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8', newline='')

    def test_evidence_link_round_trip(self):
        # Exercise the renderer and the relative click message the webview sends.
        fixture = self.assets / self.source.name / markdown_preview.BUNDLE.removeprefix('code-server/')
        program = markdown_preview.patch(fixture.read_bytes()).decode()
        program += r"""
const assert = require("node:assert/strict");
const calls = [];
const Xe = {commands: {executeCommand: (...args) => calls.push(args)}};
const link = "vscode://editorlm.editorlm/open-pdf?path=sources%2F%D7%90+%26+B.pdf&page=21&sourceId=src&versionId=v1&canonicalRevision=3";
const normalizer = {};
normalize(normalizer, value => value);
const attrs = {};
const token = {attrSet: (name, value) => attrs[name] = value};
(async () => {
    render(token, normalizer.normalizeLink(link));
    assert.doesNotMatch(attrs["data-href"], /^[a-z-]+:/i);
    await new Preview().open(attrs["data-href"]);
    assert.deepEqual(calls, [["editorlm.openPdfEvidenceLink", link]]);
    for (const ordinary of ["../../sources/file.pdf#page=4", "https://example.org",
                            "vscode://editorlm.editorlm/auth-callback?code=x"]) {
        render(token, normalizer.normalizeLink(ordinary));
        assert.equal(attrs["data-href"], ordinary);
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
"""
        subprocess.run(['node', '-'], input=program, text=True, check=True)

    def build(self, credit=True):
        builder.build(self.repo, self.assets, self.output, credit_browser=credit)
        with tarfile.open(self.output) as archive:
            return {p.name: archive.extractfile(p).read() for p in archive if p.isfile()}

    def test_real_builder_includes_both_patches_and_manifest_hashes_without_changing_sources(self):
        files = self.build()
        prefix = 'code-server/lib/vscode/'
        receipt = json.loads(files[prefix + 'editorlm-cloud-idle.json'])
        for name, digest in receipt['files'].items():
            self.assertEqual(hashlib.sha256(files[prefix + name]).hexdigest(), digest)
        self.assertIn(b'editorlm.openPreviewPdfPage', files[markdown_preview.BUNDLE])
        self.assertEqual(markdown_preview.patch(files[markdown_preview.BUNDLE]), files[markdown_preview.BUNDLE])
        manifest = {item['path']: item for item in json.loads(files['asset-manifest.json'])}
        for name, data in files.items():
            if name != 'asset-manifest.json':
                self.assertEqual(manifest[name]['sha256'], hashlib.sha256(data).hexdigest())
                self.assertEqual(manifest[name]['bytes'], len(data))
        self.assertIn(b'editorlmIdleBrowser', files[prefix + 'out/vs/code/browser/workbench/workbench.js'])
        self.assertIn(b'editorlmIdlePreload', files[prefix + 'out/vs/workbench/contrib/webview/browser/pre/index.html'])
        self.assertIn('provision/cloud-idle-activity.cjs', files)
        self.assertEqual({name: Path(name).read_bytes() for name in self.before}, self.before)
        # Simulate the existing installer's subsequent native UI preparation.
        # It must not invalidate the new paired receipt after image extraction.
        installed = self.root / 'installed/code-server'
        for name, data in files.items():
            if name.startswith(prefix):
                p = installed / name.removeprefix('code-server/')
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(data)
        probe = "console.log(JSON.stringify(require(process.argv[1]).prepare(process.argv[2])))"
        result = subprocess.run(['node', '-e', probe, str(self.repo / 'infrastructure/azure/cloud-folder-picker.cjs'),
                                 str(installed / 'lib/vscode')], capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertEqual(json.loads(result.stdout), {'changed': False})
        prepared = builder.prepare_credit_browser(self.repo, installed)
        for name, data in prepared.items():
            self.assertEqual(files['code-server/' + name], data)

    def test_legacy_image_is_not_implicitly_changed_to_credit_behavior(self):
        files = self.build(credit=False)
        prefix = 'code-server/lib/vscode/'
        self.assertEqual(files[prefix + 'out/vs/code/browser/workbench/workbench.js'], self.js.encode())
        self.assertEqual(files[prefix + 'out/vs/workbench/contrib/webview/browser/pre/index.html'], self.preload.encode())
        self.assertNotIn(prefix + 'editorlm-cloud-idle.json', files)
        self.assertNotIn('provision/cloud-idle-activity.cjs', files)
        self.assertNotIn('provision/cloud-claude-activity.cjs', files)
        self.assertNotIn('provision/cloud-codex-activity.cjs', files)

    def real_agent_preparer(self, source):
        self.agent_prepare_patch.stop()
        self.write(self.repo / 'src/gateway/cloudFundingReader.js',
                   (Path(__file__).resolve().parents[2] / 'src/gateway/cloudFundingReader.js').read_text(encoding='utf-8'))
        for name in ('cloud-codex-login.cjs', 'cloud-claude-login.cjs', 'cloud-claude-activity.cjs', 'cloud-claude-funding.cjs', 'cloud-codex-activity.cjs', 'cloud-funding-admission.cjs'):
            self.write(self.repo / 'infrastructure/azure' / name, Path(__file__).with_name(name).read_text(encoding='utf-8'))
        folder = self.assets / 'extensions/anthropic.claude-code-2.1.292'
        self.write(folder / 'extension.js', source)
        webview = os.environ.get('EDITORLM_CLAUDE_TEST_WEBVIEW')
        if webview:
            self.write(folder / 'webview/index.js', Path(webview).read_text(encoding='utf-8'))
        self.write(folder / 'package.json', json.dumps({'publisher': 'anthropic', 'name': 'claude-code', 'version': '2.1.292'}))
        return folder

    @unittest.skipUnless(os.environ.get('EDITORLM_CLAUDE_TEST_BUNDLE') and os.environ.get('EDITORLM_CODEX_TEST_BUNDLE')
                         and os.environ.get('EDITORLM_CLAUDE_TEST_WEBVIEW'), 'Pinned cached Claude host/webview and Codex required')
    def test_credit_image_native_adapter_survives_existing_login_installation(self):
        original = Path(os.environ['EDITORLM_CLAUDE_TEST_BUNDLE']).read_text(encoding='utf-8')
        source = self.real_agent_preparer(original)
        codex_original = Path(os.environ['EDITORLM_CODEX_TEST_BUNDLE']).read_text(encoding='utf-8')
        codex_source = self.repo / '.test-runtime/cloud-editor-poc-20261007/codex-linux-26.1002.51308/extension/out/extension.js'
        self.write(codex_source, codex_original)
        files = self.build()
        relative = 'extensions/anthropic.claude-code-2.1.292/extension.js'
        self.assertEqual(files['provision/cloud-funding-admission.cjs'],
                         (self.repo / 'src/gateway/cloudFundingReader.js').read_bytes())
        self.assertNotIn(b"require('../../src/", files['provision/cloud-funding-admission.cjs'])
        self.assertIn(b'_editorlm.cloudIdle.claude', files[relative])
        webview_relative = 'extensions/anthropic.claude-code-2.1.292/webview/index.js'
        self.assertIn(b'editorlm_funding_check', files[webview_relative])
        self.assertEqual((source / 'webview/index.js').read_bytes(), Path(os.environ['EDITORLM_CLAUDE_TEST_WEBVIEW']).read_bytes())
        self.assertEqual((source / 'extension.js').read_text(encoding='utf-8'), original)
        self.assertEqual(codex_source.read_text(encoding='utf-8'), codex_original)
        codex_relative = 'extensions/openai.chatgpt-26.1002.51308/out/extension.js'
        self.assertIn(b'_editorlm.cloudIdle.codex', files[codex_relative])
        manifest = {item['path']: item for item in json.loads(files['asset-manifest.json'])}
        self.assertEqual(manifest[webview_relative]['sha256'], hashlib.sha256(files[webview_relative]).hexdigest())
        self.assertEqual(manifest[webview_relative]['bytes'], len(files[webview_relative]))
        self.assertEqual(manifest[codex_relative]['sha256'], hashlib.sha256(files[codex_relative]).hexdigest())
        self.assertEqual(manifest[codex_relative]['bytes'], len(files[codex_relative]))
        installed = self.root / 'installed-agent'
        for name, data in files.items():
            p = installed / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
        before = {name: data for name, data in files.items() if name not in (relative, 'asset-manifest.json')}
        command = ['node', str(installed / 'provision/cloud-claude-login.cjs'), str(installed)]
        for changed in (True, False):
            result = subprocess.run(command, capture_output=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertEqual(json.loads(result.stdout)['changed'], changed)
        patched = (installed / relative).read_bytes()
        self.assertIn(b'_editorlm.cloudIdle.claude', patched)
        self.assertIn(b'EDITORLM-CLOUD-CLAUDE-LOGIN', patched)
        manifest = {item['path']: item for item in json.loads((installed / 'asset-manifest.json').read_bytes())}
        self.assertEqual(manifest[relative]['sha256'], hashlib.sha256(patched).hexdigest())
        self.assertEqual(manifest[relative]['bytes'], len(patched))
        self.assertEqual({name: (installed / name).read_bytes() for name in before}, before)

    def test_unknown_native_agent_fails_before_touching_previous_candidate(self):
        self.real_agent_preparer('unsupported native source')
        self.output.parent.mkdir(parents=True, exist_ok=True)
        self.output.write_bytes(b'previous candidate')
        with self.assertRaisesRegex(ValueError, 'Claude preparation failed'):
            self.build()
        self.assertEqual(self.output.read_bytes(), b'previous candidate')

    @unittest.skipUnless(os.environ.get('EDITORLM_CLAUDE_TEST_BUNDLE') and os.environ.get('EDITORLM_CLAUDE_TEST_WEBVIEW'),
                         'Pinned cached Claude host and webview required')
    def test_unknown_claude_webview_fails_before_touching_previous_candidate(self):
        self.real_agent_preparer(Path(os.environ['EDITORLM_CLAUDE_TEST_BUNDLE']).read_text(encoding='utf-8'))
        self.write(self.assets / 'extensions/anthropic.claude-code-2.1.292/webview/index.js', 'unsupported webview')
        self.output.parent.mkdir(parents=True, exist_ok=True)
        self.output.write_bytes(b'previous candidate')
        with self.assertRaisesRegex(ValueError, 'Claude webview preparation failed'): self.build()
        self.assertEqual(self.output.read_bytes(), b'previous candidate')

    @unittest.skipUnless(os.environ.get('EDITORLM_CLAUDE_TEST_BUNDLE') and os.environ.get('EDITORLM_CLAUDE_TEST_WEBVIEW'),
                         'Pinned cached Claude host and webview required')
    def test_unknown_codex_fails_before_touching_previous_candidate(self):
        self.real_agent_preparer(Path(os.environ['EDITORLM_CLAUDE_TEST_BUNDLE']).read_text(encoding='utf-8'))
        self.write(self.repo / '.test-runtime/cloud-editor-poc-20261007/codex-linux-26.1002.51308/extension/out/extension.js', 'unknown Codex')
        self.output.parent.mkdir(parents=True, exist_ok=True)
        self.output.write_bytes(b'previous candidate')
        with self.assertRaisesRegex(ValueError, 'Codex preparation failed'): self.build()
        self.assertEqual(self.output.read_bytes(), b'previous candidate')

    def test_bad_preload_fails_before_touching_a_previous_candidate(self):
        self.output.parent.mkdir(parents=True, exist_ok=True)
        self.output.write_bytes(b'previous synthetic candidate')
        self.write(self.prepath, self.preload.replace('sha256-', 'sha384-'))
        with self.assertRaisesRegex(ValueError, 'preparation failed'):
            self.build()
        self.assertEqual(self.output.read_bytes(), b'previous synthetic candidate')


if __name__ == '__main__':
    unittest.main()
