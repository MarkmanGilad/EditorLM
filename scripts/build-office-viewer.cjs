// Build the maintained viewer without changing any installed extension.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
require('./desktop-service-costs.cjs').enforce('package', require('../vendor/office-viewer-build/package.json').version);
const build = path.join(root, 'vendor/office-viewer-build');
execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.mjs'], { cwd: build, stdio: 'inherit' });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.json'], { cwd: build, stdio: 'inherit' });
execFileSync(process.execPath, ['build.mjs'], { cwd: build, stdio: 'inherit' });
const vsce = process.env.EDITORLM_VSCE_PATH || require.resolve('@vscode/vsce/vsce');
const version = JSON.parse(fs.readFileSync(path.join(build, 'package.json'), 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Review the Office viewer version');
const output = path.join(root, 'release/office-viewer/editorlm-office-' + version + '.vsix');
fs.mkdirSync(path.dirname(output), { recursive: true });
// VSCE honors SOURCE_DATE_EPOCH for ZIP order and entry timestamps. Pin the
// metadata to the renderer release so repeated builds of these bytes agree.
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--out', output], {
  cwd: path.join(build, 'extension'), stdio: 'inherit',
  env: { ...process.env, TZ: 'UTC', SOURCE_DATE_EPOCH: String(Date.UTC(2026, 11, 28) / 1000) },
});
execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python', [path.join(root, 'scripts/verify-office-vsix.py'), output, path.join(build, 'extension/dist')], { stdio: 'inherit' });
// Exercise the bytes that will ship, not only the development dist directory.
// Use the isolated Chromium profile selected by qa-browser.cjs.
if (process.platform === 'win32') {
  execFileSync(process.execPath, [path.join(root, 'scripts/test-office-viewer.cjs'), output], { stdio: 'inherit' });
}
console.log(output);
