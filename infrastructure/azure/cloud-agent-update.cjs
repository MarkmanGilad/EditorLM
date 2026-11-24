// Adapt verified native extension updates in staging, before native registration.
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const claude = require('./cloud-claude-login.cjs'), codex = require('./cloud-codex-login.cjs');
const codexActivity = require('./cloud-codex-activity.cjs');
const claudeActivity = require('./cloud-claude-activity.cjs');
const claudeFunding = require('./cloud-claude-funding.cjs');
const relative = 'code-server/lib/vscode/out/server-main.js';
const originalHash = '5cfeb2a335f4a6d6faf8749cd703a4e22a43a22ab55d41132db8ed5dddfb686a';
const anchor = 'await eU(n,a.fsPath,{sourcePath:"extension",overwrite:!0},i),this.logService.info(`Extracted extension to ${l}:`,e.id)';
const hook = 'await import("file:///opt/editorlm/provision/cloud-agent-update.cjs").then(({default:m})=>m.adapt(e.id,a.fsPath))';
const versionAnchor = 'async extractUserExtension(e,n,o,i){let s=e.toString()';
const versionHook = 'await import("file:///opt/editorlm/provision/cloud-agent-update.cjs").then(({default:m})=>m.checkVersion(e.id,e.version))';
const versionReplacement = 'async extractUserExtension(e,n,o,i){/*EDITORLM-CLOUD-AGENT-VERSION*/' + versionHook + ';/*EDITORLM-CLOUD-AGENT-VERSION-END*/let s=e.toString()';
const replacement = anchor.replace(',this.logService.info', ',/*EDITORLM-CLOUD-AGENT-UPDATE*/' + hook + '/*EDITORLM-CLOUD-AGENT-UPDATE-END*/,this.logService.info');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function strip(text) { return text.replaceAll(replacement, anchor).replaceAll(versionReplacement, versionAnchor); }
function patch(text) {
  const original = strip(text);
  if (hash(original) !== originalHash || original.split(anchor).length !== 2 || original.split(versionAnchor).length !== 2) throw Error('Unknown cloud extension installer; no files changed');
  return original.replace(anchor, replacement).replace(versionAnchor, versionReplacement);
}
function checkVersion(id, version) {
  id = id.toLowerCase();
  const adapter = id === 'anthropic.claude-code' ? claude : id === 'openai.chatgpt' ? codex : null;
  if (adapter && !adapter.releases.some(r => r.version === version)) throw Error(`EditorLM: ${id} ${version} needs a verified cloud sign-in adapter before this update can be installed.`);
  if (id === 'openai.chatgpt' && !['26.1002.51308', '26.1117.41037'].includes(version))
    throw Error(`EditorLM: ${id} ${version} needs a verified cloud activity adapter before this update can be installed.`);
}
function adapt(id, directory) {
  id = id.toLowerCase();
  if (!['anthropic.claude-code', 'openai.chatgpt'].includes(id)) return { adapted: false };
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json')));
  if ((pkg.publisher + '.' + pkg.name).toLowerCase() !== id) throw Error('Cloud extension identity mismatch');
  checkVersion(id, pkg.version);
  const adapter = id === 'anthropic.claude-code' ? claude : codex;
  const release = adapter.releases.find(r => r.version === pkg.version);
  const base = fs.realpathSync(directory), files = [];
  const prepareFile = (relativePath, patcher, expectedHash) => {
    const file = path.join(directory, relativePath), resolved = fs.realpathSync(file);
    if (!resolved.startsWith(base + path.sep) || fs.lstatSync(file).isSymbolicLink()) throw Error('Cloud extension asset escapes package');
    const before = fs.readFileSync(file), text = before.toString();
    if (expectedHash && hash(patcher.strip(text)) !== expectedHash) throw Error('Cloud extension version and bundle disagree');
    const after = Buffer.from(patcher.patch(text));
    const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: after, encoding: 'utf8' });
    if (syntax.status !== 0) throw Error('Invalid adapted cloud extension syntax');
    files.push({ file, before, after });
  };
  const nativeAdapter = id === 'anthropic.claude-code' && ['2.1.294', '2.1.331'].includes(pkg.version) ? {
    strip: text => claude.strip(claudeActivity.strip(text)),
    patch: text => claudeActivity.patch(claude.patch(text)),
  } : adapter;
  prepareFile(release.relative.split('/').slice(2).join(path.sep), nativeAdapter, release.originalHash);
  if (id === 'openai.chatgpt') {
    const expected = pkg.version === '26.1117.41037' ? codexActivity.currentHash : codexActivity.originalHash;
    prepareFile('out/extension.js', codexActivity, expected);
  } else if (pkg.version === '2.1.294' || pkg.version === '2.1.331') {
    prepareFile('webview/index.js', claudeFunding,
      pkg.version === '2.1.331' ? claudeFunding.latestHash : claudeFunding.currentHash);
  }
  for (const { file, before, after } of files) {
    if (before.equals(after)) continue;
    if (!fs.readFileSync(file).equals(before)) throw Error('Concurrent extension extraction');
    const temporary = file + '.editorlm-' + crypto.randomUUID();
    try {
      fs.writeFileSync(temporary, after, { flag: 'wx', mode: fs.statSync(file).mode & 0o777 });
      fs.renameSync(temporary, file);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  if (files.some(({ file, after }) => !fs.readFileSync(file).equals(after))) throw Error('Adapted extension readback failed');
  return { adapted: true, id, version: pkg.version, sha256: hash(files[0].after),
    activitySha256: id === 'openai.chatgpt' ? hash(files[1].after) : undefined,
    fundingSha256: id === 'anthropic.claude-code' && files[1] ? hash(files[1].after) : undefined };
}
function prepare(root) {
  const file = path.join(root, relative), manifestFile = path.join(root, 'asset-manifest.json');
  const before = fs.readFileSync(file), after = Buffer.from(patch(before.toString()));
  const previous = fs.readFileSync(manifestFile), manifest = JSON.parse(previous), entry = manifest.find(e => e.path === relative);
  if (!entry || entry.sha256 !== hash(before) || entry.bytes !== before.length) throw Error('Cloud installer manifest mismatch');
  if (spawnSync(process.execPath, ['--check', '--input-type=module'], { input: after }).status !== 0) throw Error('Invalid guarded installer syntax');
  if (before.equals(after)) return { changed: false, sha256: hash(after) };
  entry.sha256 = hash(after); entry.bytes = after.length;
  // Atomic replacement also permits staging while an old server is still loaded.
  const write = (target, bytes) => {
    const stat = fs.statSync(target), temporary = target + '.agent-update-' + crypto.randomUUID();
    try {
      fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: stat.mode & 0o777 });
      if (process.platform !== 'win32') fs.chownSync(temporary, stat.uid, stat.gid);
      fs.chmodSync(temporary, stat.mode & 0o777); fs.renameSync(temporary, target);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  };
  if (!fs.readFileSync(file).equals(before) || !fs.readFileSync(manifestFile).equals(previous)) throw Error('Concurrent installer change');
  try { write(file, after); write(manifestFile, Buffer.from(JSON.stringify(manifest))); }
  catch (error) { write(file, before); write(manifestFile, previous); throw error; }
  return { changed: true, sha256: hash(after) };
}
module.exports = { adapt, checkVersion, patch, strip, prepare, anchor, hook, versionHook, replacement, relative, originalHash };
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2])));
