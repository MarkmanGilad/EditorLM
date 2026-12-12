const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { watchLocalFile, watchTextEditor, markdownSnapshot } = require('../../resources/preview-refresh.cjs');

test('open previews follow in-place writes and replacements on the same path', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-refresh-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, '[draft].md');
  await fs.writeFile(file, 'first');
  const stamp = new Date('2026-01-01T00:00:00Z');
  const uri = { scheme: 'file', fsPath: file };
  let revision = 0;
  let deleted = false;
  const watcher = watchLocalFile(uri, () => { revision++; }, () => { deleted = true; });
  t.after(() => watcher.dispose());
  await delay(900);
  async function expectChange(write) {
    const previous = revision;
    await write();
    for (let i = 0; i < 60 && revision === previous; i++) await delay(100);
    assert.ok(revision > previous);
  }
  await expectChange(async () => {
    await fs.writeFile(file, 'second');
    await fs.utimes(file, stamp, stamp);
  });
  const replacement = path.join(folder, 'agent.tmp');
  await fs.writeFile(replacement, 'latest');
  await fs.utimes(replacement, stamp, stamp);
  await expectChange(() => fs.rename(replacement, file));
  await fs.unlink(file);
  await delay(1100);
  await expectChange(() => fs.writeFile(file, 'recreated'));
  await delay(1000);
  assert.equal(deleted, false);
  watcher.dispose();
  const final = revision;
  await fs.writeFile(file, 'closed');
  await delay(1000);
  assert.equal(revision, final);
});

test('Markdown coalesces model and disk bursts, ignores unchanged bytes and follows a same-size edit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-trailing-preview-'));
  const file = path.join(root, 'טיוטה 1.md');
  const stamp = new Date('2025-01-01T00:00:00Z');
  const write = async text => { await fs.writeFile(file,text); await fs.utimes(file,stamp,stamp); };
  await write('first');
  const viewed = [], other = [];
  const observe = list => watchLocalFile({scheme:'file', fsPath:file}, () => list.push(require('node:fs').readFileSync(file,'utf8')));
  const preview = observe(viewed), second = observe(other);
  t.after(async () => {
    preview.dispose();
    second.dispose();
    await fs.rm(root, {recursive:true,force:true,maxRetries:5});
  });
  await delay(850);
  for (const text of ['begin','middle','third','fourth','final']) {
    await write(text);
    preview.request();
    await delay(390);
    assert.deepEqual(viewed, []);
  }
  for (let i=0; i<80 && (!viewed.length || !other.length); i++) await delay(100);
  assert.deepEqual(viewed,['final']);
  assert.deepEqual(other,['final']);
  second.dispose();
  await write('final');
  await delay(2700);
  assert.deepEqual(viewed,['final']);
  await write('again');
  for (let i=0; i<80 && viewed.length===1; i++) await delay(100);
  assert.deepEqual(viewed,['final','again']);
  assert.deepEqual(other,['final']);
  await write('after');
  preview.request();
  preview.dispose();
  await delay(2200);
  assert.deepEqual(viewed,['final','again']);
});

test('queued creates do not reload a second preview or hide a write immediately after open', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-open-preview-'));
  const disk = require('node:fs');
  const watches = [], calls = [];
  t.after(async () => {
    watches.forEach(w => w.dispose());
    await fs.rm(root, {recursive:true,force:true,maxRetries:5});
  });
  const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  let saved = hash('first');
  for (const name of ['one.md', 'two.md', 'three.md']) {
    const file = path.join(root, name);
    disk.writeFileSync(file, 'first');
    const changed = () => calls.push([name,disk.readFileSync(file,'utf8')]);
    const uri = {scheme:'file',fsPath:file};
    watches.push(name === 'three.md' ? watchTextEditor(uri, () => saved, changed) : watchLocalFile(uri, changed));
    if (name === 'three.md') disk.writeFileSync(file, 'later');
  }
  await delay(3100);
  assert.deepEqual(calls, [['three.md','later']]);
  const file = path.join(root, 'three.md');
  disk.writeFileSync(file, 'local edit');
  saved = hash('local edit');
  disk.writeFileSync(file, 'later');
  await delay(3100);
  assert.deepEqual(calls, [['three.md','later'],['three.md','later']]);
});

test('Markdown renders current disk text even with a stale model and preserves unsaved edits', async () => {
  let disk = 'first\r\nline';
  let reads = 0;
  const workspace = { fs: { readFile: async () => { reads++; return Buffer.from(disk); } },
    decode: async bytes => bytes.toString() };
  const document = { uri: {}, version: 1, isDirty: false, encoding: 'utf8', getText: () => 'draft' };
  const first = await markdownSnapshot(workspace, document);
  assert.equal(first.lineCount, 2);
  disk = 'new text';
  const second = await markdownSnapshot(workspace, document, first);
  assert.notEqual(second.version, first.version);
  assert.equal(second.getText(), disk);
  assert.equal(await markdownSnapshot(workspace, document, second), second);
  document.isDirty = true;
  const before = reads;
  assert.equal((await markdownSnapshot(workspace, document, second)).getText(), 'draft');
  assert.equal(reads, before);
  document.isDirty = false;
  workspace.decode = async () => { document.isDirty = true; return disk; };
  assert.equal((await markdownSnapshot(workspace, document, second)).getText(), 'draft');
});
