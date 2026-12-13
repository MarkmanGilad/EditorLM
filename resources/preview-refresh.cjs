const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const quietMs = 1400;
const windowsSaveSampleMs = 240;
const directories = new Map();
const sameFile = (a, b) => !!a && !!b && a.ino === b.ino && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.dev === b.dev;
const nameKey = name => process.platform === 'win32' || process.platform === 'darwin'
  ? name.normalize('NFC').toLowerCase() : name;

// Two writes to a newly opened small file can share the same Windows clock
// tick, size and file ID. Capture only a bounded, recent local revision before
// returning to the caller. Large and remote content stays on the async path.
function recentOpeningDigest(file, info) {
  if (!info.isFile() || info.size > 256n * 1024n ||
      Math.abs(Date.now() - Number(info.ctimeMs)) > 1000) return;
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.allocUnsafe(Number(info.size));
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) === bytes.length) return createHash('sha256').update(bytes).digest('hex');
  } finally { fs.closeSync(fd); }
}

// Do not call fs.watch on Windows: short paths can abort the extension host
// in libuv's fs-event callback (libuv#5010). Reuse the editor's file events.
// A literal parent and a shallow pattern also handle names containing [].
function observeWindowsFolder(dir, changed) {
  const {workspace, RelativePattern} = require('vscode');
  const watcher = workspace.createFileSystemWatcher(new RelativePattern(dir, '*'));
  const receive = uri => {
    if (uri.scheme === 'file' && nameKey(path.dirname(uri.fsPath)) === nameKey(dir))
      changed(path.basename(uri.fsPath));
  };
  try {
    watcher.onDidChange(receive);
    watcher.onDidCreate(receive);
    watcher.onDidDelete(receive);
    return {close: () => watcher.dispose()};
  } catch (error) { watcher.dispose(); throw error; }
}

// A directory event can see a timestamp-preserving rewrite that stat polling
// missed. Watch the parent, not the inode that an atomic save replaces.
function observeDirectory(file, notify) {
  const dir = path.dirname(file);
  let entry = directories.get(dir);
  if (!entry) {
    const listeners = new Map();
    try {
      const changed = name => {
        if (name) for (const callback of listeners.get(nameKey(name)) || []) callback();
      };
      const watcher = process.platform === 'win32' ? observeWindowsFolder(dir, changed) :
        fs.watch(dir, {persistent:false}, (_event, name) => changed(name));
      entry = {watcher, listeners};
      directories.set(dir, entry);
      watcher.on?.('error', () => {
        if (directories.get(dir) === entry) directories.delete(dir);
        watcher.close(); // The independent stat watcher is still active.
      });
    } catch { return () => {}; } // Synced/network volumes may not support events.
  }
  const key = nameKey(path.basename(file));
  if (!entry.listeners.has(key)) entry.listeners.set(key, new Set());
  const callbacks = entry.listeners.get(key);
  callbacks.add(notify);
  return () => {
    callbacks.delete(notify);
    if (!callbacks.size) entry.listeners.delete(key);
    if (!entry.listeners.size && directories.get(dir) === entry) {
      directories.delete(dir);
      entry.watcher.close();
    }
  };
}

// An OOXML writer may pause after writing document parts and before closing
// the ZIP. Avoid replacing the current view with an incomplete archive.
async function closedOfficePackage(handle, size) {
  if (size < 22) return false;
  const tail = Buffer.alloc(Math.min(size, 65535 + 22));
  if ((await handle.read(tail, 0, tail.length, size - tail.length)).bytesRead !== tail.length) return false;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] !== 0x50 || tail.readUInt32LE(i) !== 0x06054b50 || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    const length = tail.readUInt32LE(i + 12), start = tail.readUInt32LE(i + 16);
    if (start === 0xffffffff || length === 0xffffffff) return true; // ZIP64
    if (length < 46 || start + length > size - tail.length + i) return false;
    const head = Buffer.alloc(4);
    return (await handle.read(head, 0, 4, start)).bytesRead === 4 && head.readUInt32LE() === 0x02014b50;
  }
  return false;
}

async function fingerprint(file, info, office, current) {
  const handle = await fs.promises.open(file, 'r');
  try {
    if (!sameFile(info, await handle.stat({bigint:true}))) return;
    if (office && !await closedOfficePackage(handle, Number(info.size))) return;
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, Number(info.size)));
    let position = 0;
    while (position < Number(info.size)) {
      if (!current()) return;
      const {bytesRead} = await handle.read(chunk, 0, chunk.length, position);
      if (!bytesRead) return;
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    if (current() && sameFile(info, await fs.promises.stat(file, {bigint:true}))) return hash.digest('hex');
  } finally { await handle.close(); }
}

// Only publish the trailing, stable revision. No content reads on idle polls.
// request() also coalesces VS Code's text-model notifications with disk events.
function watchLocalFile(uri, onChange, onDelete, onUnavailable, editorDigest) {
  if (uri.scheme !== 'file') return { dispose() {}, request() {} };
  const file = uri.fsPath;
  const office = /\.(?:doc[xm]|xls[xm]|ppt[xm])$/i.test(file);
  let disposed = false, timer, sequence = 0, lastDigest = editorDigest?.(), modelChanged = false, retries = 0;
  let observedEditor = lastDigest;
  let pendingInfo;
  let removed = false, unavailable = false, reading = 0;
  async function inspect(info, current) {
    reading++;
    try { return await fingerprint(file, info, office, current); }
    finally { reading--; }
  }
  const arm = (id, ms, sample = false) => {
    clearTimeout(timer);
    const delay = sample ? Math.min(ms, windowsSaveSampleMs) : ms;
    timer = setTimeout(() => void settle(id, ms - delay), delay);
    timer.unref?.();
  };
  function schedule(info) {
    if (disposed) return;
    retries = 0;
    pendingInfo = info;
    // A pair of Windows copies can restore every timestamp between two
    // watchFile polls. Sample metadata only while a local save is pending.
    // A quiet folder keeps its ordinary poll rate and never reads contents.
    const sample = process.platform === 'win32' && info?.size > 0n && !file.startsWith('\\\\');
    arm(++sequence, quietMs, sample);
  }
  async function settle(id, remaining) {
    const current = () => !disposed && id === sequence;
    if (!current()) return;
    try {
      const info = await fs.promises.stat(file, {bigint:true});
      if (!current() || !info.isFile()) return;
      // A retry for an incomplete ZIP or a locked file can land between the
      // writer's next save and the next stat notification. The new revision
      // must have its own quiet interval before it can replace the old view.
      if (pendingInfo ? !sameFile(info, pendingInfo) : retries > 0) return schedule(info);
      pendingInfo = info;
      if (remaining) return arm(id, remaining, true);
      // Give a truncate/replace save an extra interval before accepting an empty file.
      if (info.size === 0n && retries === 0) { retries++; return arm(id, quietMs); }
      const digest = await inspect(info, current);
      if (!current()) return;
      if (digest) {
        // A save followed by a revert can restore the original bytes within
        // one quiet interval. Compare with the editor's last save as well.
        if (editorDigest && observedEditor !== editorDigest()) lastDigest = observedEditor = editorDigest();
        const changed = digest !== lastDigest || modelChanged || removed;
        if (changed) onChange();
        lastDigest = digest;
        if (editorDigest) observedEditor = editorDigest();
        removed = unavailable = modelChanged = false;
        return;
      }
    } catch (error) {
      if (!current()) return;
      // A transient lock during a sample must not advance the normal retry
      // or deletion deadlines.
      if (remaining) return arm(id, remaining);
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        pendingInfo = undefined;
        if (!retries++) return arm(id, 1100);
        if (!removed) { removed = true; onDelete?.(); }
        return;
      }
    }
    // A sharing violation can disappear without another filesystem event.
    // Keep the old view while the file is locked or its ZIP is incomplete.
    if (current()) {
      if (++retries >= 6 && !unavailable) { unavailable = true; onUnavailable?.(); }
      arm(id, Math.min(10000, 500 * 2 ** Math.min(retries, 5)));
    }
  }
  // Some Windows providers emit a directory event on read access. Do not
  // cancel our own verification. Its final path stat catches concurrent writes.
  const directoryDispose = observeDirectory(file, () => { if (!reading) schedule(); });
  const changed = (now, previous) => {
    if (!sameFile(now, previous) || now.nlink !== previous.nlink) schedule(now);
  };
  // watchFile samples its baseline asynchronously. A write immediately after
  // subscription can otherwise become the baseline without a notification.
  let opening;
  if (process.platform === 'win32' && !editorDigest && !file.startsWith('\\\\')) {
    try {
      opening = fs.statSync(file, {bigint:true});
      lastDigest = recentOpeningDigest(file, opening);
    } catch { schedule(); }
  }
  fs.watchFile(file, {bigint:true, persistent:false, interval:650}, changed);
  if (process.platform === 'win32' && lastDigest) schedule();
  // A shared directory may still deliver a queued create event. Let previews
  // that read on open seed their first stable digest despite the notification.
  // An editor has already read the bytes, so use that exact revision instead.
  if (!editorDigest && !lastDigest) fs.promises.stat(file, {bigint:true}).then(async info => {
    const initial = () => !disposed && !lastDigest;
    if (!initial() || !info.isFile()) return;
    if (opening && !sameFile(opening, info)) {
      if (!sequence) schedule(info);
      return;
    }
    if (info.size > 8n * 1024n * 1024n) return;
    const digest = await inspect(info, initial);
    if (initial()) {
      if (digest) lastDigest = digest;
      else if (!sequence) schedule();
    }
  }).catch(() => { if (!sequence) schedule(); });
  return {
    request() { modelChanged = true; schedule(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      directoryDispose();
      fs.unwatchFile(file, changed);
    }
  };
}

// The preview renderer uses uri, version, lineCount and getText(). A reopened
// TextDocument may start at version 1 again. Negative revisions also bypass
// the Markdown parser's shared cache of positive TextDocument versions.
async function markdownSnapshot(workspace, document, previous) {
  let text;
  const version = document.version;
  if (!document.isDirty) {
    const bytes = await workspace.fs.readFile(document.uri);
    text = await workspace.decode(bytes, { encoding: document.encoding });
  }
  if (text === undefined || document.isDirty || document.version !== version) text = document.getText();
  if (previous && previous.getText() === text) return previous;
  return {
    uri: document.uri,
    version: (previous?.version ?? 0) - 1,
    lineCount: text.split(/\r\n|\r|\n/).length,
    getText: () => text,
  };
}

const watchTextEditor = (uri, digest, onChange) => watchLocalFile(uri, onChange, undefined, undefined, digest);
module.exports = { watchLocalFile, watchTextEditor, markdownSnapshot };
