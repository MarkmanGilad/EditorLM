import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, '../office-viewer-source/packages/vscode-extension');
const published = path.join(here, 'node_modules/@silurus/ooxml/dist');
const out = path.join(here, 'extension');
await fs.mkdir(path.join(out, 'dist'), { recursive: true });
const packageJson = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
packageJson.version = JSON.parse(await fs.readFile(path.join(here, 'package.json'), 'utf8')).version;
packageJson.publisher = 'editorlm';
packageJson.contributes.configuration.properties['ooxmlViewer.mcpServer.enabled'].default = 'never';
packageJson.displayName = 'EditorLM Office Viewer';
packageJson.files = ['README.md', 'LICENSE', 'icon.png', 'THIRD_PARTY_NOTICES.md', 'JSZIP_LICENSE.md',
  'dist/extension.js', 'dist/editorlm-preview-refresh.cjs', 'dist/webview.js', 'dist/*_parser_bg.wasm',
  'dist/assets/render-worker-*.js'];
delete packageJson.dependencies;
delete packageJson.devDependencies;
delete packageJson.scripts;
await fs.writeFile(path.join(out, 'package.json'), JSON.stringify(packageJson, null, 2));
for (const name of ['README.md', 'icon.png']) {
  await fs.copyFile(path.join(source, name), path.join(out, name));
}
await fs.copyFile(path.resolve(here, '../../resources/preview-refresh.cjs'), path.join(out, 'dist/editorlm-preview-refresh.cjs'));
await fs.copyFile(path.resolve(source, '../..', 'LICENSE'), path.join(out, 'LICENSE'));
await fs.copyFile(path.join(here, 'node_modules/@silurus/ooxml/THIRD_PARTY_NOTICES.md'), path.join(out, 'THIRD_PARTY_NOTICES.md'));
await fs.copyFile(path.join(here, 'node_modules/jszip/LICENSE.markdown'), path.join(out, 'JSZIP_LICENSE.md'));
await esbuild.build({
  entryPoints: [path.join(source, 'src/extension.ts')], bundle: true, format: 'cjs',
  platform: 'node', target: 'node18', external: ['vscode'], minify: true,
  outfile: path.join(out, 'dist/extension.js'),
  plugins: [{ name: 'shared-preview-refresh', setup(build) {
    build.onResolve({ filter: /\/resources\/preview-refresh\.cjs$/ }, () =>
      ({ path: './editorlm-preview-refresh.cjs', external: true }));
  }}],
});
await esbuild.build({
  entryPoints: [path.join(source, 'src/webview/bootstrap.ts')], bundle: true, format: 'iife',
  platform: 'browser', target: 'es2020', minify: true,
  nodePaths: [path.join(here, 'node_modules')],
  outfile: path.join(out, 'dist/webview.js'),
  banner: { js: 'var __ooxmlModuleUrl = document.currentScript.src;' },
  define: { 'import.meta.url': '__ooxmlModuleUrl' },
  plugins: [{ name: 'published-renderer-0.92.0', setup(build) {
    build.onResolve({ filter: /^@silurus\/ooxml-(docx|xlsx|pptx)$/ }, args => ({ path: path.join(published, args.path.split('-').pop() + '.mjs') }));
    build.onResolve({ filter: /^@silurus\/ooxml-core$/ }, () => ({ path: path.join(here, 'core-shim.ts') }));
    build.onResolve({ filter: /^@silurus\/ooxml-core\/mathjax-stix2$/ }, () => ({ path: path.join(published, 'mathjax-stix2.js') }));
    build.onResolve({ filter: /^\.\/advancedChartRenderers$/ }, () => ({ path: path.join(here, 'renderers-shim.ts') }));
  } }],
});
// The published renderer locates WASM and worker assets relative to the script.
for (const name of await fs.readdir(published)) {
  if (name.endsWith('.wasm')) await fs.copyFile(path.join(published, name), path.join(out, 'dist', name));
}
await fs.cp(path.join(published, 'assets'), path.join(out, 'dist/assets'), { recursive: true });

// The 0.92 renderer adds body/note bounds checks, but Word can still collapse
// header/footer paragraph spacing. Extend just the verified overlap condition.
// Stop the build for a changed control flow or a missing, duplicate or stale worker.
const spacing = (await fs.readFile(path.resolve(here, '../../desktop/docx-story-spacing.js'), 'utf8'))
  .replaceAll('\r\n', '\n').trim();
const webFile = path.join(out, 'dist/webview.js');
const web = await fs.readFile(webFile, 'utf8');
const workers = new Set(web.match(/assets\/render-worker-[\w-]+\.js/g));
const docs = new Map([[webFile, web]]);
for (const name of workers) {
  const file = path.join(out, 'dist', name);
  const data = await fs.readFile(file, 'utf8');
  if (data.includes('word/document.xml') && data.includes('flowBounds')) docs.set(file, data);
}
if (docs.size !== 2) throw Error('Review Office Word worker selection');
const overlap = /\.flowBounds\.heightPt===0\)&&\([\w$]+\|\|[\w$]+\|\|[\w$]+\)&&[\w$]+\(([\w$]+)\(([\w$]+),([\w$]+)\),\1\(([\w$]+),[\w$]+\),[\w$]+\)\)(?=throw new [\w$]+\(["\x60]FLOW_OVERLAP["\x60],\x60\$\{\2\.id\} overlaps \$\{\4\.id\}\x60)/g;
for (const [file, text] of docs) {
  if ([...text.matchAll(overlap)].length !== 1 || text.includes('function sharesParagraphSpacing')) {
    throw Error('Review the Office paragraph spacing rule for ' + path.basename(file));
  }
  await fs.writeFile(file, text.replace(overlap, (condition, _bounds, first, domain, second) =>
    condition.slice(0, -1) + '&&!' + spacing + '(' + [domain, first, second].join(',') + '))'));
}
console.log('Built EditorLM Office Viewer', packageJson.version, 'from maintained source + pinned 0.92.0 renderer.');
