const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { watchLocalFile, watchTextEditor, markdownSnapshot } = require('../../resources/preview-refresh.cjs');

test('Windows folder events detect an in-place PowerPoint replacement with identical stat data', async () => {
  const file = 'C:\\Work\\[טיוטה] 1.pptx', uri = {scheme:'file', fsPath:file};
  const bytes = Buffer.alloc(68);
  bytes.writeUInt32LE(0x02014b50, 0);
  bytes.writeUInt32LE(0x06054b50, 46);
  bytes.writeUInt32LE(46, 58);
  const stats = {isFile:()=>true, size:68n, ctimeMs:1n, mtimeNs:1n, ctimeNs:1n, ino:2n};
  const listeners = {}, timers = new Set(), events = [];
  let reads=0, disposed=0, native=0;
  const disk = {
    watch() { native++; throw Error('unsafe native watcher'); },
    statSync:()=>stats, watchFile(){}, unwatchFile(){},
    promises: {stat:async()=>stats, open:async()=>{
      reads++;
      return {stat:async()=>stats, close:async()=>{}, read:async (dest, offset, size, start) =>
        ({bytesRead:bytes.copy(dest,offset,start,start+size)})};
    }},
  };
  const vscode = {
    RelativePattern:class { constructor(base, pattern) {this.base=base; this.pattern=pattern;} },
    workspace:{createFileSystemWatcher(pattern) {
      assert.equal(pattern.base,'C:\\Work');
      assert.equal(pattern.pattern,'*', 'do not treat the filename as a glob');
      return {onDidChange:fn=>listeners.change=fn, onDidDelete:fn=>listeners.remove=fn,
        onDidCreate:fn=>listeners.create=fn, dispose:()=>disposed++};
    }},
  };
  const stub = {exports:{}};
  const source = await fs.readFile(require.resolve('../../resources/preview-refresh.cjs'),'utf8');
  require('node:vm').runInNewContext(source, {
    process:{platform:'win32'}, module:stub, Buffer,
    require:name => name==='node:fs'?disk:name==='node:path'?path.win32:name==='vscode'?vscode:require(name),
    setTimeout:(fn,ms)=>{const timer={fn,ms};timers.add(timer);return timer;}, clearTimeout:timer=>timers.delete(timer),
  });
  const drain = () => new Promise(resolve => setImmediate(resolve));
  const tick = async () => {
    assert.equal(timers.size, 1);
    const [timer] = timers;
    assert.equal(timer.ms, 1400);
    timers.delete(timer); timer.fn(); await drain();
  };
  const watcher = stub.exports.watchLocalFile(uri,()=>events.push(bytes[20]));
  await drain();
  assert.equal(reads, 1);
  assert.equal(typeof listeners.change, 'function');
  listeners.change({...uri,fsPath:'C:\\Work\\other.pptx'});
  listeners.change({...uri,fsPath:'C:\\Other\\[טיוטה] 1.pptx'});
  assert.equal(timers.size, 0);
  for (let i=1; i<=6; i++) {
    bytes[20] = i;
    listeners.change({...uri,fsPath:file.toUpperCase()});
  }
  assert.equal(reads, 1);
  await tick();
  assert.deepEqual(events,[6]);
  listeners.remove(uri); listeners.create(uri); await tick();
  assert.deepEqual(events,[6], 'same bytes stay on screen');
  watcher.dispose(); watcher.dispose();
  assert.equal(disposed,1);
  assert.equal(native,0);
});

test('Windows previews avoid native short-path events and restart the quiet period after an incomplete save', async () => {
  const file = path.win32.join('C:\\Users', 'RUNNER~1', 'שלב 1.md');
  const uri = {scheme:'file',fsPath:file};
  let nativeCalls=0, reads=0, now, notify, timer;
  const disk = {
    watch() { nativeCalls++; throw Error('unsafe directory watch'); },
    watchFile(name, _options, callback) { assert.equal(name,file); notify=callback; },
    unwatchFile(name,callback) { assert.equal(name,file); assert.equal(notify,callback); notify=undefined; },
    promises:{
      stat:async () => now,
      open:async () => { reads++; throw Error('read before the new revision settled'); },
    },
  };
  const stub = {exports:{}};
  const source = await fs.readFile(require.resolve('../../resources/preview-refresh.cjs'),'utf8');
  require('node:vm').runInNewContext(source, {
    process:{platform:'win32'}, module:stub, Buffer,
    require:name => name === 'node:fs' ? disk : name === 'node:path' ? path.win32 : require(name),
    setTimeout: (fn,ms) => (timer={fn,ms}), clearTimeout: () => { timer=undefined; },
  });
  const watcher = stub.exports.watchTextEditor(uri, () => 'saved', () => assert.fail('premature refresh'));
  const tick = async () => { timer.fn(); await new Promise(resolve => setImmediate(resolve)); };
  assert.equal(nativeCalls,0);
  now = {isFile:() => true, size:0n, mtimeNs:1n};
  notify(now, {size:4n, mtimeNs:0n});
  await tick(); // A writer has only truncated the file.
  now = {...now, size:20n, mtimeNs:2n};
  await tick(); // The retry precedes the next stat notification.
  let elapsed=0;
  while (elapsed+timer.ms < 1400) {
    assert.ok(timer.ms>0);
    elapsed+=timer.ms;
    await tick();
  }
  assert.equal(reads,0);
  assert.equal(elapsed+timer.ms,1400);
  watcher.dispose();
  assert.equal(notify,undefined);
  assert.equal(timer,undefined);
});

test('Windows fallback does not publish alternating saves that reuse the same timestamps between polls', async () => {
  // A copy can restore size, mtime, ctime and file ID. A 650 ms poll sees
  // the same revision while an agent alternates two copies every 330 ms.
  const file = 'C:\\Work\\report.docx';
  let clock = 0, reads = 0, stats = 0, notify;
  const timers = new Set(), events = [];
  const revision = () => clock >= 1980 ? 3 : 1 + Math.floor(clock / 330) % 2;
  const attributes = () => ({
    isFile: () => true, size:68n, ino:9n, mtimeNs:BigInt(revision()), ctimeNs:BigInt(revision())
  });
  const disk = {
    watchFile(_path, _options, fn) { notify=fn; },
    unwatchFile() {},
    promises:{
      stat:async () => { stats++; return attributes(); },
      open:async () => {
        reads++;
        const bytes=Buffer.alloc(68);
        bytes.writeUInt32LE(0x02014b50,0);
        bytes.writeUInt32LE(0x06054b50,46);
        bytes.writeUInt32LE(46,58);
        bytes[20]=revision();
        return {stat:async()=>attributes(), close:async()=>{}, read:async(dest,offset,size,start) =>
          ({bytesRead:bytes.copy(dest,offset,start,start+size)})};
      }
    }
  };
  const stub = {exports:{}};
  const source = await fs.readFile(require.resolve('../../resources/preview-refresh.cjs'),'utf8');
  require('node:vm').runInNewContext(source, {
    process:{platform:'win32'}, module:stub, Buffer,
    require:name => name==='node:fs'?disk:name==='node:path'?path.win32:require(name),
    setTimeout:(fn,ms)=>{ const t={fn,due:clock+ms}; timers.add(t); return t; },
    clearTimeout:t=>timers.delete(t)
  });
  const advance = async end => {
    for (;;) {
      const [next]=[...timers].sort((a,b)=>a.due-b.due);
      if (!next || next.due>end) break;
      clock=next.due;
      timers.delete(next);
      next.fn();
      await new Promise(resolve=>setImmediate(resolve));
    }
    clock=end;
  };
  const watcher=stub.exports.watchLocalFile({scheme:'file',fsPath:file},()=>events.push(revision()),undefined,undefined,()=>'opening');
  try {
    await advance(60);
    notify(attributes(),{size:46n,ino:9n});
    // The next two ordinary polls at 710 and 1360 ms match the first
    // notification. The fallback receives no additional directory events.
    await advance(1979);
    assert.deepEqual(events,[],'an intermediate revision reached the preview');
    assert.equal(reads,0,'a burst must not trigger repeated document reads');
    await advance(2010);
    notify(attributes(),{...attributes(),mtimeNs:1n});
    await advance(3409);
    assert.deepEqual(events,[]);
    await advance(3410);
    assert.deepEqual(events,[3]);
    assert.equal(reads,1);
    const settled=stats;
    await advance(20000);
    assert.equal(stats,settled,'idle previews must not keep sampling');
    notify(attributes(),{size:42n});
    watcher.dispose();
    assert.equal(timers.size,0);
  } finally { watcher.dispose(); }
});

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
  for (const name of ['one.md', 'two.md', 'three.md', 'four.md']) {
    const file = path.join(root, name);
    disk.writeFileSync(file, 'first');
    const changed = () => calls.push([name,disk.readFileSync(file,'utf8')]);
    const uri = {scheme:'file',fsPath:file};
    watches.push(name === 'three.md' ? watchTextEditor(uri, () => saved, changed) : watchLocalFile(uri, changed));
    if (name === 'three.md' || (name === 'four.md' && process.platform === 'win32')) disk.writeFileSync(file, 'later');
  }
  await delay(3100);
  const expected = [['three.md','later']];
  if (process.platform === 'win32') expected.push(['four.md','later']);
  assert.deepEqual(calls.sort(), [...expected].sort());
  const file = path.join(root, 'three.md');
  disk.writeFileSync(file, 'local edit');
  saved = hash('local edit');
  disk.writeFileSync(file, 'later');
  await delay(3100);
  assert.deepEqual(calls.sort(), [...expected,['three.md','later']].sort());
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
