import * as esbuild from 'esbuild';
import { patchPptxMedia } from './pptx-media-patch.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, '../office-viewer-source/packages/vscode-extension');
const published = path.join(here, 'node_modules/@silurus/ooxml/dist');
const out = path.join(here, 'extension');
await fs.mkdir(path.join(out, 'dist'), { recursive: true });
const packageJson = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
packageJson.publisher = 'editorlm';
packageJson.displayName = 'EditorLM Office Viewer';
delete packageJson.dependencies;
delete packageJson.devDependencies;
delete packageJson.scripts;
await fs.writeFile(path.join(out, 'package.json'), JSON.stringify(packageJson, null, 2));
for (const name of ['README.md', 'icon.png']) {
  await fs.copyFile(path.join(source, name), path.join(out, name));
}
await fs.copyFile(path.resolve(source, '../..', 'LICENSE'), path.join(out, 'LICENSE'));
await fs.copyFile(path.join(here, 'node_modules/@silurus/ooxml/THIRD_PARTY_NOTICES.md'), path.join(out, 'THIRD_PARTY_NOTICES.md'));
await fs.copyFile(path.join(here, 'node_modules/jszip/LICENSE.markdown'), path.join(out, 'JSZIP_LICENSE.md'));
await esbuild.build({
  entryPoints: [path.join(source, 'src/extension.ts')], bundle: true, format: 'cjs',
  platform: 'node', target: 'node18', external: ['vscode'], minify: true,
  outfile: path.join(out, 'dist/extension.js'),
});
await esbuild.build({
  entryPoints: [path.join(source, 'src/webview/bootstrap.ts')], bundle: true, format: 'iife',
  platform: 'browser', target: 'es2020', minify: true,
  nodePaths: [path.join(here, 'node_modules')],
  outfile: path.join(out, 'dist/webview.js'),
  banner: { js: 'var __ooxmlModuleUrl = document.currentScript.src;' },
  define: { 'import.meta.url': '__ooxmlModuleUrl' },
  plugins: [{ name: 'published-renderer-0.86.1', setup(build) {
    let patchedPptx = false;
    build.onResolve({ filter: /^editorlm-pptx-media$/ }, () => ({ path: path.join(source, 'src/webview/pptxMedia.ts') }));
    build.onLoad({ filter: /pptx-BxJ_RBSY\.js$/ }, async args => {
      const contents = patchPptxMedia(await fs.readFile(args.path, 'utf8'));
      patchedPptx = true;
      return { contents, loader: 'js', resolveDir: path.dirname(args.path) };
    });
    build.onEnd(() => { if (!patchedPptx) throw new Error('Pinned PPTX media adapter was not applied'); });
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
console.log('Built EditorLM Office Viewer 0.86.6 from maintained source + pinned 0.86.1 renderer.');
