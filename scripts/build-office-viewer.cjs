// Build the maintained viewer without changing any installed extension.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const build = path.join(root, 'vendor/office-viewer-build');
execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.mjs'], { cwd: build, stdio: 'inherit' });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.json'], { cwd: build, stdio: 'inherit' });
execFileSync(process.execPath, ['build.mjs'], { cwd: build, stdio: 'inherit' });
const vsce = process.env.EDITORLM_VSCE_PATH || require.resolve('@vscode/vsce/vsce');
const output = path.join(root, 'release/office-viewer/editorlm-office-0.86.6.vsix');
fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--out', output], { cwd: path.join(build, 'extension'), stdio: 'inherit' });
execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python', [path.join(root, 'scripts/verify-office-vsix.py'), output, path.join(build, 'extension/dist')], { stdio: 'inherit' });
// Exercise the bytes that will ship, not only the development dist directory.
// The browser harness currently uses the installed Windows Edge runtime.
if (process.platform === 'win32') {
  execFileSync(process.execPath, [path.join(root, 'scripts/test-office-viewer.cjs'), output], { stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(root, 'scripts/test-pptx-media-browser.cjs'), output], { stdio: 'inherit' });
}
console.log(output);
