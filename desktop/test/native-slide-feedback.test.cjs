'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { runInNewContext } = require('node:vm');

// Use the packaging adapter itself, including its exact link dispatcher and
// error boundary. Only the surrounding minified VS Code class is a double.
const adapter = execFileSync(process.env.EDITORLM_TEST_SERVICE_PYTHON ||
    (process.platform === 'win32' ? 'python' : 'python3'), ['-IB', '-c', [
  'import sys; sys.path.insert(0, sys.argv[1])',
  'from evidence_viewers import adapt_markdown_links',
  'fixture = b\'t.normalizeLink=r=>{try{ c.attrSet("data-href",u) async#x(t){if(Xe.workspace)return "ordinary"}\'',
  'adapted = adapt_markdown_links(fixture)',
  'sys.stdout.buffer.write(adapted[adapted.index(b"async#x(t)"):])',
].join('\n'), path.resolve(__dirname, '..')], { encoding: 'utf8', windowsHide: true });

function preview(executeCommand, language = 'en') {
  const messages = [];
  const Xe = {
    env: { language },
    workspace: {},
    Uri: { joinPath: (uri, ...parts) => [uri.path, ...parts].join('/') },
    commands: { executeCommand },
    window: { showErrorMessage: message => messages.push(message) },
  };
  const panel = runInNewContext('new class {resource={scheme:"file",path:"work/summary.md"};click(t){return this.#x(t)}' + adapter + '}',
    { Xe, Error });
  return { click: link => panel.click(link), messages };
}
const encoded = link => './?editorlm-evidence=' + encodeURIComponent(link);
const citation = 'editorlm://editorlm.editorlm/open-slide?slide=28&line=3';

test('native preview uses the slide command once, independent of legacy command feedback', async () => {
  for (const language of ['en','he']) {
    const detail = language === 'en' ? 'No slide 28. This presentation has 27 slides.'
      : 'שקף 28 לא קיים. במצגת יש 27 שקפים.';
    const calls = [];
    const { click, messages } = preview(async (id, link) => {
      calls.push([id, link]);
      throw new Error(detail);
    }, language);
    assert.equal(await click(encoded(citation)), undefined);
    assert.deepEqual(calls, [['editorlm.openSlideEvidenceLink', citation]]);
    assert.deepEqual(messages, [detail]);
  }
});

test('native preview preserves successful results, range and other link routes', async () => {
  const calls = [], ok = { opened: true };
  const { click, messages } = preview(async (...args) => { calls.push(args); return ok; });
  for (const scheme of ['editorlm','vscode','vscode-insiders']) {
    const slide = scheme + '://editorlm.editorlm/open-slide?slide=26&line=2';
    assert.equal(await click(encoded(slide)), ok);
    assert.deepEqual(calls.pop(), ['editorlm.openSlideEvidenceLink', slide]);
  }
  assert.equal(await click('sources/deck%201.pptx#slide=26-27'), ok);
  assert.deepEqual(calls.pop(), ['editorlm.openSlideAt', 'work/summary.md/../sources/deck 1.pptx', 'slide=26-27']);
  for (const path of ['open-pdf?page=2','open-media?start=7']) {
    const link = 'editorlm://editorlm.editorlm/' + path;
    assert.equal(await click(encoded(link)), ok);
    assert.deepEqual(calls.pop(), ['editorlm.openPdfEvidenceLink', link]);
  }
  assert.equal(await click('sources/image.png'), 'ordinary');
  assert.deepEqual(calls, []);
  assert.deepEqual(messages, []);
});

test('native preview reports a rejected relative slide, without swallowing other failures', async () => {
  const { click, messages } = preview(async () => { throw new Error('The slide number is outside this presentation.'); }, 'he-IL');
  assert.equal(await click('sources/deck.pptx#slide=28'), undefined);
  assert.deepEqual(messages, ['מספר השקף חורג מטווח השקפים במצגת.']);
  for (const failure of [new Error('No slide 28. This presentation has 27 slides.\n/hidden/diagnostics'),
    new Error('C:\\Private\\deck.pptx'), 'unknown', undefined, { message: 'No slide 28. This presentation has 27 slides.' }]) {
    const result = preview(async () => { throw failure; });
    await assert.rejects(result.click(encoded(citation)), problem => problem === failure);
    assert.deepEqual(result.messages, ['Could not open the slide. Check the reference.']);
  }
});

test('errors unrelated to slides remain the responsibility of their original handlers', async () => {
  const error = new Error('not a slide error');
  const { click, messages } = preview(async () => { throw error; });
  for (const kind of ['pdf','media']) {
    await assert.rejects(click(encoded('editorlm://editorlm.editorlm/open-' + kind + '?x=2')), problem => problem === error);
  }
  assert.deepEqual(messages, []);
});

test('a malformed encoded link is never sent to a command or treated as a missing slide', async () => {
  let calls = 0;
  const { click, messages } = preview(async () => { calls++; });
  await assert.rejects(click('./?editorlm-evidence=%E0%A4'), { name: 'URIError' });
  assert.equal(calls, 0);
  assert.deepEqual(messages, []);
});
