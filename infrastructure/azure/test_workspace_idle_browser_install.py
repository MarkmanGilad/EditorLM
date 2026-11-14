"""Repair the real synthetic browser pair without any running VM or profile."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import unittest

import test_workspace_billing_browser as browser_fixture


class BrowserInstallTests(unittest.TestCase):
    def setUp(self):
        fixture = browser_fixture.BrowserImageTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.root = fixture.root / 'installed'
        shutil.copytree(fixture.app, self.root / 'code-server/lib/vscode')
        self.manifest = self.root / 'asset-manifest.json'
        self.manifest.write_text(json.dumps([
            dict(path=p.relative_to(self.root).as_posix(), bytes=p.stat().st_size,
                 sha256=hashlib.sha256(p.read_bytes()).hexdigest())
            for p in self.root.rglob('*') if p.is_file()]), encoding='utf-8')
        self.helper = Path(__file__).with_name('install-cloud-idle-browser.cjs')

    def run_node(self, body, *, success=True):
        # Exercise portable file/receipt behavior in unprivileged CI temp dirs.
        # Production CLI additionally requires root and protected ancestors.
        code = "process.getuid=undefined;const h=require(process.argv[1]),fs=require('fs');const root=process.argv[2];" + body
        result = subprocess.run(['node', '-e', code, str(self.helper), str(self.root)],
                                capture_output=True, text=True, timeout=30)
        if success: self.assertEqual(result.returncode, 0, result.stderr)
        else: self.assertNotEqual(result.returncode, 0)
        return result

    def originals(self):
        return {p.relative_to(self.root).as_posix(): p.read_bytes()
                for p in self.root.rglob('*') if p.is_file() and '.browser-idle-backups' not in p.parts}

    def test_missing_pair_repaired_verified_and_second_install_is_noop(self):
        self.run_node('h.verifyAssets(root)', success=False)
        original = self.originals()
        result = self.run_node('console.log(JSON.stringify(h.installAssets(root)))')
        self.assertTrue(json.loads(result.stdout)['changed'])
        self.run_node('h.verifyAssets(root)')
        installed = self.originals()
        result = self.run_node('console.log(JSON.stringify(h.installAssets(root)))')
        self.assertFalse(json.loads(result.stdout)['changed'])
        self.assertEqual(self.originals(), installed)
        self.run_node("const p=require(require('path').join(require('path').dirname(process.argv[1]),'cloud-folder-picker.cjs'));if(p.prepare(require('path').join(root,'code-server/lib/vscode')).changed)throw Error('folder initialization changed pair');h.verifyAssets(root)")
        self.assertEqual(installed['code-server/lib/vscode/product.json'], original['code-server/lib/vscode/product.json'])
        backups = list((self.root / '.browser-idle-backups').iterdir())
        self.assertEqual(len(backups), 1)
        for name, data in original.items():
            if name in ('code-server/lib/vscode/product.json', browser_fixture.markdown_preview.BUNDLE):
                self.assertEqual(installed[name], data)
                self.assertFalse((backups[0] / name).exists())
                continue
            self.assertEqual((backups[0] / name).read_bytes(), data)

    def test_modified_file_fails_before_any_change(self):
        workbench = self.root / 'code-server/lib/vscode/out/vs/code/browser/workbench/workbench.js'
        workbench.write_bytes(workbench.read_bytes() + b'// unexpected')
        before = self.originals()
        self.run_node('h.installAssets(root)', success=False)
        self.assertEqual(self.originals(), before)
        self.assertFalse((self.root / '.browser-idle-backups').exists())

    def test_write_failure_restores_pair_and_inventory(self):
        before = self.originals()
        self.run_node("let count=0;h.installAssets(root,(r,n,b)=>{fs.writeFileSync(require('path').join(r,n),b);if(++count===2)throw Error('injected failure');})", success=False)
        self.assertEqual(self.originals(), before)
        self.assertFalse((self.root / '.browser-idle-lock').exists())
        self.run_node('h.installAssets(root);h.verifyAssets(root)')

    def test_existing_lock_rejects_without_overwriting(self):
        (self.root / '.browser-idle-lock').mkdir()
        before = self.originals()
        self.run_node('h.installAssets(root)', success=False)
        self.assertEqual(self.originals(), before)

    def test_native_distribution_change_invalidates_readiness(self):
        self.run_node('h.installAssets(root)')
        product = self.root / 'code-server/lib/vscode/product.json'
        product.write_text(json.dumps({'commit':'unknown'}), encoding='utf-8')
        self.run_node('h.verifyAssets(root)', success=False)

    def test_linked_backup_is_rejected_without_following_it(self):
        destination = self.root.parent / 'external'
        destination.mkdir()
        try: (self.root / '.browser-idle-backups').symlink_to(destination, target_is_directory=True)
        except OSError: self.skipTest('OS requires symlink privilege')
        before = self.originals()
        self.run_node('h.installAssets(root)', success=False)
        self.assertEqual(self.originals(), before)
        self.assertEqual(list(destination.iterdir()), [])


if __name__ == '__main__': unittest.main()
