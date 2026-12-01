'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {runInNewContext} = require('node:vm');
const path = require('node:path');

test('branded titlebar can be created for an auxiliary editor window', () => {
  const source = 'this.dragRegion=IC(this.rootContainer,E("div.titlebar-drag-region"))';
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const script = 'import sys; from pathlib import Path; sys.path.insert(0,str(Path("desktop").resolve())); from build_gate import brand_workbench_titlebar; print(brand_workbench_titlebar(sys.stdin.read()),end="")';
  const patched = spawnSync(python, ['-c', script], {
    cwd:path.join(__dirname, '../..'), input:source, encoding:'utf8'
  });
  assert.equal(patched.status, 0, patched.stderr);

  let appended;
  const childDocument = {createElement() { throw Error('Child document cannot create elements'); }};
  const mainDocument = {createElement(tag) { return {tag}; }};
  const leftContent = {ownerDocument:childDocument, append(node) { appended = node; }};
  runInNewContext(patched.stdout, {
    document:mainDocument, leftContent, rootContainer:{}, IC:() => ({}), E:() => ({})
  });
  assert.equal(appended.tag, 'span');
  assert.equal(appended.className, 'editorlm-wordmark');
  assert.equal(appended.textContent, 'EditorLM');
});
