const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sharesSpacing = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docx-story-spacing.js'), 'utf8'));
function paragraph(yPt, lineHeight, afterPt) {
  return { kind: 'paragraph', flowDomainId: 'first-header', flowBounds: { yPt, heightPt: lineHeight + afterPt },
    spacing: { beforePt: 0, afterPt }, lines: [{ bounds: { yPt, heightPt: lineHeight } }] };
}

test('collapsed paragraph spacing in a page header or footer permits adjacent text and empty paragraphs', () => {
  const first = paragraph(35, 27, 3);
  const second = paragraph(62, 23, 3);
  for (const kind of ['header', 'footer']) {
    assert.equal(sharesSpacing({kind}, first, second), true);
    assert.equal(sharesSpacing({kind}, second, first), true);
    assert.equal(sharesSpacing({kind}, first, {...second, lines: []}), true);
  }
});

test('overlapping content, unrelated domains and other block kinds retain the renderer checks', () => {
  const first = paragraph(35, 27, 3);
  const next = paragraph(62, 23, 3);
  const header = {kind: 'header'};
  assert.equal(sharesSpacing(header, first, paragraph(61, 23, 3)), false);
  assert.equal(sharesSpacing(header, {...first, lines: [{bounds: {yPt: 35, heightPt: 29}}]}, next), false);
  assert.equal(sharesSpacing(header, first, {...next, kind: 'table'}), false);
  assert.equal(sharesSpacing(header, first, {...next, flowDomainId: 'body'}), false);
  assert.equal(sharesSpacing({kind: 'body'}, first, next), false);
});
