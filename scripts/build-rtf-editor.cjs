// Build only from the maintained source; no installed extension or project is an input.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
require('./desktop-service-costs.cjs').enforce('package', require('../vendor/rtf-markdown-editor/package.json').version);
const source = path.join(root, 'vendor/rtf-markdown-editor');
const modules = path.resolve(process.env.EDITORLM_RTF_NODE_MODULES || path.join(source, 'node_modules'));
const dependency = createRequire(path.join(modules, '../package.json'));
const esbuild = dependency('esbuild');
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
const stage = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'editorlm-rtf-package-'));
for (const name of ['media']) {
  if (fs.existsSync(path.join(source, name))) fs.cpSync(path.join(source, name), path.join(stage, name), { recursive: true, filter: p => !/\.(ts|map)$/.test(p) });
}
for (const name of ['package.json', 'LICENSE']) fs.copyFileSync(path.join(source, name), path.join(stage, name));
fs.writeFileSync(path.join(stage, 'README.md'), '# EditorLM RTF Markdown Editor\n\nMaintained MIT-licensed distribution of NextGenPowerToys RTF Markdown Editor 3.3.1 with selected 3.3.2 fixes for local images, file matching and Windows exports. Includes Hebrew editing, table-link preservation and EditorLM PDF page, recording and PowerPoint slide navigation. Upstream: https://github.com/NextGenPowerToys/rtf-markdown-editor\n');
// Upstream debug output can contain full document and image contents.
const common = { absWorkingDir: source, tsconfigRaw: {}, nodePaths: [modules], bundle: true,
  drop: ['console'] };
esbuild.buildSync({ ...common, entryPoints: ['src/extension.ts'], outfile: path.join(stage, 'dist/extension.js'), external: ['vscode', 'pdfjs-dist', 'tesseract.js', 'canvas'], format: 'cjs', platform: 'node' });
esbuild.buildSync({ ...common, entryPoints: ['media/editor.ts'], outfile: path.join(stage, 'media/editor.bundle.js'), format: 'iife', platform: 'browser' });
fs.writeFileSync(path.join(stage, '.vscodeignore'), '**/*.map\n');
const output = path.join(root, 'release', 'rtf-editor', `editorlm-rtf-${manifest.version}.vsix`);
fs.mkdirSync(path.dirname(output), { recursive: true });
// The release environment supplies a previously installed VSCE; never download implicitly.
const vsce = process.env.EDITORLM_VSCE_PATH || require.resolve('@vscode/vsce/vsce');
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--allow-missing-repository', '--out', output], { cwd: stage, stdio: 'inherit' });
execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python', [path.join(root, 'scripts/verify-rtf-vsix.py'), output], { stdio: 'inherit' });
fs.writeFileSync(path.join(root, 'release/rtf-editor/build.json'), JSON.stringify({ version: manifest.version, stage, output }, null, 2));
console.log(output);
