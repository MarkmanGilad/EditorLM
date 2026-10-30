'use strict';
// Paired static browser assets only. Never restart a service, touch a profile,
// navigate a browser or treat installation as evidence of client inactivity.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { prepareAssets, assetPaths } = require('./cloud-idle-activity.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const relatives = Object.values(assetPaths);
const prefix = 'code-server/lib/vscode/';

function protectedPath(info) {
  if (info.isSymbolicLink() || (process.getuid && (info.uid !== 0 || (info.mode & 0o022))))
    throw Error('Browser asset path is not protected');
}

function directory(root, relative) {
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try { fs.mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = fs.lstatSync(current);
    protectedPath(info);
    if (!info.isDirectory()) throw Error('Browser backup directory invalid');
  }
  return current;
}

function regular(root, relative, optional = false) {
  let file = root;
  for (const part of relative.split('/')) {
    file = path.join(file, part);
    let info;
    try { info = fs.lstatSync(file); } catch (error) {
      if (optional && file === path.join(root, relative) && error.code === 'ENOENT') return undefined;
      throw error;
    }
    protectedPath(info);
    if (info.isSymbolicLink() || (file === path.join(root, relative) ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()))
      throw Error('Browser asset path is not a plain file');
    if (info.isFile() && info.size > 32 * 1024 * 1024) throw Error('Browser asset too large');
  }
  return fs.readFileSync(file);
}

function inputs(softwareRoot) {
  const root = path.resolve(softwareRoot);
  if (fs.realpathSync(root) !== root) throw Error('Browser software root is linked');
  for (let current = root; ; current = path.dirname(current)) {
    protectedPath(fs.lstatSync(current));
    if (current === path.dirname(current)) break;
  }
  const app = path.join(root, 'code-server/lib/vscode');
  const raw = regular(root, 'asset-manifest.json');
  if (raw.length > 32 * 1024 * 1024) throw Error('Browser inventory too large');
  const list = JSON.parse(raw), entries = new Map();
  if (!Array.isArray(list)) throw Error('Browser inventory invalid');
  for (const item of list) {
    if (!item || typeof item.path !== 'string' || entries.has(item.path)) throw Error('Browser inventory duplicate');
    entries.set(item.path, item);
  }
  const before = new Map([['asset-manifest.json', raw]]);
  for (const relative of relatives) {
    const name = prefix + relative, bytes = regular(root, name, relative === assetPaths.idleReceipt);
    const entry = entries.get(name);
    if (bytes ? !entry || entry.sha256 !== sha(bytes) || entry.bytes !== bytes.length : entry !== undefined)
      throw Error('Browser inventory does not match installed files');
    before.set(name, bytes);
  }
  return { root, app, list, entries, before };
}

function verifyAssets(softwareRoot) {
  const value = inputs(softwareRoot), receiptBytes = value.before.get(prefix + assetPaths.idleReceipt);
  if (!receiptBytes) throw Error('Browser activity receipt missing');
  const receipt = JSON.parse(receiptBytes);
  const product = JSON.parse(regular(value.root, prefix + 'product.json'));
  const expected = relatives.filter(name => name !== assetPaths.idleReceipt).sort();
  if (receipt.schemaVersion !== 1 || receipt.patchVersion !== 1 || !receipt.files
    || receipt.nativeCommit !== product.commit || product.checksums
    || !['ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf', '8b41915d25547e2edd553bab03ea4cbd621f98c5'].includes(product.commit)
    || Object.keys(receipt.files).sort().join() !== expected.join()
    || expected.some(name => receipt.files[name] !== sha(value.before.get(prefix + name))))
    throw Error('Browser activity receipt mismatch');
  const workbench = value.before.get(prefix + assetPaths.workbench).toString();
  const preload = value.before.get(prefix + assetPaths.preload).toString();
  const worker = value.before.get(prefix + assetPaths.worker).toString();
  if (!workbench.includes('_editorlm.cloudIdle.snapshot')
    || !workbench.includes('r.editorlmIdle=' + JSON.stringify(sha(value.before.get(prefix + assetPaths.preload))))
    || !preload.includes('editorlm-idle-snapshot') || !preload.includes('/*EDITORLM-WORKER-BOOTSTRAP*/')
    || !worker.includes('editorlm-claim-webview')) throw Error('Browser activity hooks missing');
  return { schemaVersion: 1, receiptSha256: sha(receiptBytes), state: 'browser-activity-ready' };
}

function atomic(root, name, bytes) {
  const target = path.join(root, name), temporary = target + '.idle-' + crypto.randomUUID();
  try {
    const fd = fs.openSync(temporary, 'wx', 0o644);
    try { fs.writeFileSync(fd, bytes); fs.fchmodSync(fd, 0o644); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, target);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function installLocked(softwareRoot, write) {
  const { root, app, entries, before } = inputs(softwareRoot);
  // Match image preparation so the subsequent native folder initializer is a
  // no-op and cannot invalidate this paired activity receipt.
  const prepared = prepareAssets(app, {
    workbenchPatch: require('./cloud-folder-picker.cjs').patch,
    receiptPatch: receipt => { receipt.folderPickerRoot = '/srv/editorlm/user/Documents'; receipt.documentsTrust = 'native-user-approval'; },
  }), after = new Map();
  for (const [relative, text] of Object.entries(prepared)) {
    if (!relatives.includes(relative)) throw Error('Unexpected prepared browser asset');
    const name = prefix + relative, bytes = Buffer.from(text);
    after.set(name, bytes); entries.set(name, { path: name, sha256: sha(bytes), bytes: bytes.length });
  }
  if (after.size !== relatives.length) throw Error('Incomplete browser pair');
  after.set('asset-manifest.json', Buffer.from(JSON.stringify([...entries.values()])));
  const changed = [...after].filter(([name, bytes]) => !before.get(name)?.equals(bytes));
  if (!changed.length) return { changed: false, ...verifyAssets(root) };
  // Keep recoverable originals outside every user profile. A failed or killed
  // preparation cannot silently bless a partly changed browser inventory.
  const backup = directory(root, '.browser-idle-backups/' + sha(before.get('asset-manifest.json')));
  for (const [name, bytes] of before) {
    if (!bytes) continue;
    const saved = path.join(backup, name);
    const parent = path.posix.dirname(name);
    if (parent !== '.') directory(backup, parent);
    const existing = regular(backup, name, true);
    if (existing) { if (!existing.equals(bytes)) throw Error('Browser backup changed'); }
    else fs.writeFileSync(saved, bytes, { flag: 'wx', mode: 0o600 });
  }
  // Publish the new cache URL last; existing browser sessions keep their code.
  changed.sort(([a], [b]) => Number(a === prefix + assetPaths.shell) - Number(b === prefix + assetPaths.shell));
  const written = [];
  try {
    for (const [name, bytes] of changed) { written.push(name); write(root, name, bytes); }
    return { changed: true, ...verifyAssets(root) };
  } catch (error) {
    for (const name of written.reverse()) {
      const bytes = before.get(name);
      if (bytes) atomic(root, name, bytes); else fs.rmSync(path.join(root, name), { force: true });
    }
    throw error;
  }
}

function installAssets(softwareRoot, write = atomic) {
  const { root } = inputs(softwareRoot);
  const lock = path.join(root, '.browser-idle-lock');
  fs.mkdirSync(lock, { mode: 0o700 }); // Existing or interrupted operation fails closed.
  try { return installLocked(root, write); } finally { fs.rmdirSync(lock); }
}

module.exports = { installAssets, verifyAssets };
if (require.main === module) {
  if (process.getuid?.() !== 0 || process.argv.length !== 4 || !['--install', '--verify'].includes(process.argv[2]))
    throw Error('Root browser asset operation required');
  console.log(JSON.stringify((process.argv[2] === '--install' ? installAssets : verifyAssets)(process.argv[3])));
}
