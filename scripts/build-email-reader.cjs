// Build only from the maintained source in vendor/email-reader; no installed extension or project is an input.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
require('./desktop-service-costs.cjs').enforce('package', require('../vendor/email-reader/package.json').version);
const source = path.join(root, 'vendor/email-reader');
const modules = path.resolve(process.env.EDITORLM_EMAIL_NODE_MODULES || path.join(source, 'node_modules'));
if (!fs.existsSync(modules)) {
  // Dependencies are pinned by vendor/email-reader/package-lock.json.
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: source, stdio: 'inherit', shell: process.platform === 'win32' });
}
const dependency = createRequire(path.join(modules, '../package.json'));
const esbuild = dependency('esbuild');
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-email-package-'));
fs.cpSync(path.join(source, 'assets'), path.join(stage, 'assets'), { recursive: true });
const stagedManifest = { ...manifest };
delete stagedManifest.dependencies;
delete stagedManifest.devDependencies;
fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`);
fs.copyFileSync(path.join(source, 'LICENSE'), path.join(stage, 'LICENSE'));
fs.writeFileSync(path.join(stage, 'README.md'), '# EditorLM Email Reader\n\nMaintained MIT-licensed distribution of VictorChen Email Reader 0.2.6 (https://marketplace.visualstudio.com/items?itemName=VictorChen.email-reader). Adds Hebrew/RTL fixes: MSG bodies stored only as RTF-encapsulated HTML are decoded with their declared code pages, and plain-text fallbacks use automatic direction. See vendor/email-reader/UPSTREAM.md in the EditorLM repository.\n');
esbuild.buildSync({ absWorkingDir: source, nodePaths: [modules], bundle: true, entryPoints: ['out/extension.js'], outfile: path.join(stage, 'dist/extension.js'), external: ['vscode'], format: 'cjs', platform: 'node', target: 'node18', logLevel: 'warning' });
fs.writeFileSync(path.join(stage, '.vscodeignore'), '**/*.map\n');
const output = path.join(root, 'release', 'email-reader', `editorlm-email-${manifest.version}.vsix`);
fs.mkdirSync(path.dirname(output), { recursive: true });
// The release environment supplies a previously installed VSCE; never download implicitly.
const vsce = process.env.EDITORLM_VSCE_PATH || require.resolve('@vscode/vsce/vsce');
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--allow-missing-repository', '--out', output], { cwd: stage, stdio: 'inherit' });
execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python', [path.join(root, 'scripts/verify-email-vsix.py'), output], { stdio: 'inherit' });
fs.writeFileSync(path.join(root, 'release/email-reader/build.json'), JSON.stringify({ version: manifest.version, stage, output }, null, 2));
console.log(output);
