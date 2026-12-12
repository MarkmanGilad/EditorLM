if (require.main === module) require('./test-report.cjs').superviseEntry('test-rtf-images');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const root = path.resolve('vendor/rtf-markdown-editor');
const modules = process.env.EDITORLM_RTF_NODE_MODULES || path.join(root, 'node_modules');
const dependency = require('node:module').createRequire(path.join(modules, '../package.json'));
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'editorlm-images-'));

async function verify() {
  const out = path.join(temp, 'test.cjs');
  dependency('esbuild').buildSync({
    absWorkingDir:root, nodePaths:[modules], outfile:out, bundle:true, platform:'node',
    tsconfigRaw:{}, drop:['console'], stdin:{contents:[
      'export {htmlToMarkdown} from "./htmlProcessor";',
      'export {markdownToHtml} from "./markdownProcessor";',
      'export {exportToHTML} from "./htmlExporter";',
      'export * from "./imagePaths";',
      'export * from "./documentFiles";',
    ].join('\n'), resolveDir:path.join(root, 'src/utils'), loader:'ts'}
  });
  const {htmlToMarkdown, markdownToHtml, exportToHTML, markdownImageName, localImageName, documentFiles} = require(out);
  const manifest = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
  const menu = manifest.contributes.menus['editor/title'][0].when;
  const extensions = new RegExp(menu.split('/')[1], 'i');
  assert.ok(extensions.test('.MD') && extensions.test('.MarkDown') && !extensions.test('.md2'));
  assert.ok(!manifest.activationEvents.includes('onStartupFinished'));
  if (path.matchesGlob) {
    for (const file of ['test.MD','מכתב.MarkDown','report.Pdf','sample.DOCX','sample.HTM','sample.Html']) {
      assert.ok(path.matchesGlob('folder/' + file, documentFiles), file);
    }
  }
  const doc = path.join(temp, 'מסמך עברי.MD');
  const png = Buffer.from('iVBORw0KGgo=', 'base64');
  for (const raw of ['.attachments/.דו״ח (2) 50%/איור 1.PNG','.attachments/.file%20name/מסמך (3).png',
                     '.attachments/.a & b/#1.png','.attachments/.name/img.png']) {
    const file = path.join(temp, raw);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, png);
    const uri = pathToFileURL(file);
    const md = htmlToMarkdown('<img src="' + uri.href + '" alt="דוגמה">', {}, doc).trim();
    assert.equal(md, '![דוגמה](' + markdownImageName(raw) + ')');
    for (const source of [md, htmlToMarkdown('<img src="' + uri.href + '" width="80">', {}, doc)]) {
      const {html} = markdownToHtml(source);
      const src = /<img [^>]*src="([^"]+)"/.exec(html)?.[1];
      assert.ok(src, html);
      assert.equal(localImageName(src, temp), raw);
      assert.equal(htmlToMarkdown(html, {}, doc).trim(), source.trim());
      const standalone = await exportToHTML(source, {selfContained:true, basePath:temp, includeStyles:false});
      assert.ok(!standalone.includes('mermaid.initialize(') && standalone.length < 500000);
      assert.ok(standalone.includes('data:image/png;base64,' + png.toString('base64')), source);
    }
    const view = 'https://file+.vscode-resource.vscode-cdn.net' + uri.pathname;
    assert.equal(htmlToMarkdown('<img src="' + view + '" alt="דוגמה">', {}, doc).trim(), md);
  }
  const prior = '![](.attachments/.מסמך בדיקה (2)/image_1.png)';
  assert.match(markdownToHtml(prior).html, /<img [^>]*%20/);
  assert.doesNotMatch(markdownToHtml('~~~\n' + prior + '\n~~~').html, /<img /);
  assert.equal(localImageName('%2e%2e/%2f/x.png'), '%2e%2e/%2f/x.png');
  for (const src of ['data:image/png;base64,AA==','https://example.test/a.png','//example.test/a.png','\\\\unc\\a.png'])
    assert.equal(localImageName(src, temp), undefined);
  console.log('RTF image source, webview, save/reload, HTML export, legacy pasted markup, case-insensitive document matching passed.');
}
verify().catch(error => {console.error(error); process.exitCode=1;})
  .finally(() => fs.rmSync(temp, {recursive:true, force:true, maxRetries:5}));
