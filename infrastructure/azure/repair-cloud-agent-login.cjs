// Bounded operator repair of current installed cloud authentication adapters.
// No downloads, version changes, credentials, settings or process restarts.
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const claude = require('./cloud-claude-login.cjs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function within(file, directory) {
  const relative = path.relative(directory, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
function plan(root, home) {
  root = fs.realpathSync(root); home = fs.realpathSync(home);
  const extensions = fs.realpathSync(path.join(home, '.local/share/code-server/extensions'));
  const registry = path.join(extensions, 'extensions.json');
  if (fs.lstatSync(registry).isSymbolicLink()) throw Error('Unexpected registry link');
  const registryBytes = fs.readFileSync(registry), rows = JSON.parse(registryBytes);
  const selected = rows.filter(row => row.identifier?.id?.toLowerCase() === 'anthropic.claude-code');
  if (selected.length !== 1) throw Error('Expected one registered Claude extension');
  const row = selected[0], directory = fs.realpathSync(row.location.path);
  if (!within(directory, extensions) && !within(directory, path.join(root, 'extensions'))) throw Error('Unmanaged Claude path');
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json')));
  if (pkg.publisher?.toLowerCase() !== 'anthropic' || pkg.name !== 'claude-code' || pkg.version !== row.version || !['./extension.js', 'extension.js'].includes(pkg.main)) throw Error('Claude registration identity mismatch');
  const file = path.join(directory, 'extension.js');
  if (fs.lstatSync(file).isSymbolicLink()) throw Error('Unexpected Claude bundle link');
  const before = fs.readFileSync(file), after = Buffer.from(claude.patch(before.toString()));
  const release = claude.releases.find(r => r.version === row.version);
  if (!release || hash(claude.strip(before.toString())) !== release.originalHash) throw Error('Claude version and bundle disagree');
  const syntax = spawnSync(process.execPath, ['--check'], { input: after, encoding: 'utf8' });
  if (syntax.status !== 0) throw Error('Invalid Claude bundle syntax');
  const changes = [{ file, before, after }];
  if (within(file, root)) {
    const manifest = path.join(root, 'asset-manifest.json'), bytes = fs.readFileSync(manifest), entries = JSON.parse(bytes);
    const entry = entries.find(item => item.path === path.relative(root, file).split(path.sep).join('/'));
    if (!entry || entry.sha256 !== hash(before) || entry.bytes !== before.length) throw Error('Managed Claude manifest mismatch');
    entry.sha256 = hash(after); entry.bytes = after.length;
    changes.push({ file: manifest, before: bytes, after: Buffer.from(JSON.stringify(entries)) });
  }
  return { version: row.version, bundle: file, changes: changes.filter(c => !c.before.equals(c.after)) };
}
function atomic(file, bytes, stat) {
  const temporary = file + '.login-repair-' + crypto.randomUUID();
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: stat.mode & 0o777 });
    if (process.platform !== 'win32') fs.chownSync(temporary, stat.uid, stat.gid);
    fs.chmodSync(temporary, stat.mode & 0o777); fs.renameSync(temporary, file);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
function repair(root, home, backup) {
  const prepared = plan(root, home), changed = [];
  if (prepared.changes.length) {
    fs.mkdirSync(backup, { recursive: false, mode: 0o700 });
    for (const [index, change] of prepared.changes.entries()) {
      change.stat = fs.statSync(change.file);
      fs.writeFileSync(path.join(backup, String(index)), change.before, { flag: 'wx', mode: 0o600 });
    }
    fs.writeFileSync(path.join(backup, 'receipt.json'), JSON.stringify(prepared.changes.map((c, index) => ({ index, file: c.file, before: hash(c.before), after: hash(c.after), mode: c.stat.mode & 0o777, uid: c.stat.uid, gid: c.stat.gid }))), { flag: 'wx', mode: 0o600 });
    try {
      for (const change of prepared.changes) {
        if (!fs.readFileSync(change.file).equals(change.before)) throw Error('Concurrent authentication asset change');
        atomic(change.file, change.after, change.stat); changed.push(change);
      }
      for (const change of changed) if (!fs.readFileSync(change.file).equals(change.after)) throw Error('Repair readback failed');
    } catch (error) {
      for (const change of changed.reverse()) {
        if (!fs.readFileSync(change.file).equals(change.after)) throw Error('Concurrent change prevents rollback');
        atomic(change.file, change.before, change.stat);
      }
      throw error;
    }
  }
  if (plan(root, home).changes.length) throw Error('Repair is not stable');
  return { version: prepared.version, bundle: prepared.bundle, changedFiles: prepared.changes.map(c => c.file), sha256: hash(fs.readFileSync(prepared.bundle)) };
}
module.exports = { plan, repair };
if (require.main === module) console.log(JSON.stringify(repair(process.argv[2], process.argv[3], process.argv[4])));
