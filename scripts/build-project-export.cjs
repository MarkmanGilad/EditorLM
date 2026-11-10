// Independently versioned cloud component; never packages or replaces EditorLM core.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const esbuild = require(path.join(root, 'vendor/email-reader/node_modules/esbuild'));
const vsce = require.resolve('@vscode/vsce/vsce');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'resources/project-export/package.json'), 'utf8'));
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-project-export-build-'));
fs.copyFileSync(path.join(root, 'resources/project-export/package.json'), path.join(stage, 'package.json'));
fs.writeFileSync(path.join(stage, 'README.md'), '# EditorLM Project ZIP Download\n\nUse Download Project ZIP in the existing Projects view. Exports saved source files, work, processing records and embeddings without upgrading or reprocessing the project. Uses the EditorLM cloud browser connection.\n');
esbuild.buildSync({ absWorkingDir: root, entryPoints: ['src/addons/projectExport.ts'], outfile: path.join(stage, 'dist/extension.js'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['vscode'], logLevel: 'warning' });
const output = path.join(root, 'release/project-export', `editorlm-project-export-${manifest.version}.vsix`);
fs.mkdirSync(path.dirname(output), { recursive: true });
if (fs.existsSync(output)) throw Error('Increment resources/project-export/package.json before building another VSIX.');
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--allow-missing-repository', '--skip-license', '--out', output], { cwd: stage, stdio: 'inherit' });
const sha256 = createHash('sha256').update(fs.readFileSync(output)).digest('hex');
fs.writeFileSync(path.join(path.dirname(output), 'build.json'), JSON.stringify({ version: manifest.version, output, stage, sha256 }, null, 2));
console.log(JSON.stringify({ output, sha256 }));
