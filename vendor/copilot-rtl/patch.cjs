// EditorLM compatibility layer for NabiKAZ Copilot RTL 2.3.0 (GPL-3.0-only).
// Keep every VS Code integrity entry; update only the deliberately patched files.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const candidates = [
  'out/vs/code/electron-sandbox/workbench/workbench.html',
  'out/vs/code/electron-sandbox/workbench/workbench.esm.html',
  'out/vs/code/electron-browser/workbench/workbench.html',
];
const block = '<!-- COPILOT-RTL-PATCH:START -->\n<script src="./vscode-copilot-rtl/copilot-rtl-fix.js"></script>\n<!-- COPILOT-RTL-PATCH:END -->\n';
// EditorLM: Monaco already renders, moves the caret and hit-tests RTL lines
// when a line's text direction is RTL, but VS Code never enables it. One hook
// at the start of the view model's line-direction resolver lets rtl-fix.js
// choose the direction for the Copilot prompt input only. An unknown bundle
// shape simply leaves the prompt input unpatched.
const bundleKey = 'vs/workbench/workbench.desktop.main.js';
const hookStart = '/*EDITORLM-RTL-INPUT*/';
const hookEnd = '/*EDITORLM-RTL-INPUT-END*/';
const hookAnchor = /_getTextDirection\(([A-Za-z_$][\w$]*),[A-Za-z_$][\w$]*\)\{/g;
const hook = line => `${hookStart}try{let __editorlmRtl=globalThis.__editorlmLineDirection?.(this,${line});if(__editorlmRtl===0||__editorlmRtl===1)return __editorlmRtl}catch{}${hookEnd}`;
const hookPattern = /\/\*EDITORLM-RTL-INPUT\*\/.*?\/\*EDITORLM-RTL-INPUT-END\*\//g;
const checksum = bytes => createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
const defaults = { direction: 'auto', fontFamily: 'Vazirmatn', fontSize: 13, lineHeight: 1.6 };
function fail(message) { throw new Error(`Copilot RTL: ${message}`); }
function readOptional(file) { try { return fs.readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; } }
function atomic(file, bytes) {
  const tmp = `${file}.editorlm-${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: readOptional(file) ? fs.statSync(file).mode & 0o777 : 0o644 }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
const htmlTarget = {
  strip: text => text.includes(block) ? text.replace(block, '') : text,
  foreign: text => text.includes('COPILOT-RTL-PATCH:'),
  insert(text) { if (!text.includes('</head>')) fail('unsupported workbench HTML.'); return text.replace('</head>', block + '</head>'); },
};
const bundleTarget = {
  strip: text => text.replace(hookPattern, ''),
  foreign: text => text.includes('EDITORLM-RTL-INPUT'),
  insert(text) {
    const anchors = [...text.matchAll(hookAnchor)];
    if (anchors.length !== 1) return text;
    const { index, 0: match, 1: line } = anchors[0];
    const at = index + match.length;
    return text.slice(0, at) + hook(line) + text.slice(at);
  },
};
function ownedBy(receipt, product, key, originalChecksum, currentChecksum) {
  if (receipt?.commit !== product.commit) return false;
  const entry = receipt.schemaVersion === 2 ? receipt.files?.[key]
    : receipt.schemaVersion === 1 && receipt.file === key ? receipt : undefined;
  return entry?.originalChecksum === originalChecksum && entry?.patchedChecksum === currentChecksum;
}
function backedUpHtmlChecksum(appRoot, key, product) {
  // Upstream 2.3.0 removes the HTML checksum and keeps both original files.
  // Recover only that exact, reversible modification of this same VS Code build.
  const productBytes = readOptional(path.join(appRoot, 'product.json.copilot-rtl-bak'));
  const htmlBytes = readOptional(path.join(appRoot, 'out', key + '.copilot-rtl-bak'));
  const currentBytes = readOptional(path.join(appRoot, 'out', key));
  if (!productBytes || !htmlBytes || !currentBytes || !product.commit ||
      Object.hasOwn(product.checksums || {}, key)) return undefined;
  let backup;
  try { backup = JSON.parse(productBytes); } catch { return undefined; }
  const digest = backup?.checksums?.[key];
  if (typeof digest !== 'string' || checksum(htmlBytes) !== digest) return undefined;
  const text = currentBytes.toString('utf8');
  if (!text.includes(block) || htmlTarget.foreign(htmlTarget.strip(text)) ||
      !Buffer.from(htmlTarget.strip(text)).equals(htmlBytes)) return undefined;
  const restored = { ...product, checksums: { ...product.checksums, [key]: digest } };
  // Reject backups from a different build or with any other metadata/checksum change.
  if (!isDeepStrictEqual(restored, backup)) return undefined;
  return digest;
}
function plan(appRoot, key, target, product, receipt, enabled, required) {
  const file = path.join(appRoot, 'out', key);
  const expected = product.checksums?.[key] ?? (required ? backedUpHtmlChecksum(appRoot, key, product) : undefined);
  if (typeof expected !== 'string') {
    if (required) fail('the original HTML integrity entry is missing and no matching verified RTL backup is available; repair VS Code and retry.');
    return undefined;
  }
  const bytes = readOptional(file);
  if (!bytes) { if (required) fail('workbench HTML was not found.'); return undefined; }
  const text = bytes.toString('utf8');
  const original = target.strip(text);
  if (target.foreign(original)) fail('unrecognized or duplicate RTL modification.');
  const originalChecksum = checksum(Buffer.from(original));
  const currentChecksum = checksum(bytes);
  const owned = ownedBy(receipt, product, key, originalChecksum, currentChecksum);
  // Accept a pristine installation or the exact upstream 2.3.0 block, whose
  // stripped bytes still match Microsoft's original checksum. Never bless an
  // unknown edit merely because a marker or an old backup is present.
  if (expected !== originalChecksum && !(original !== text && owned && expected === currentChecksum)) {
    fail('unexpected workbench modification; no integrity metadata was changed.');
  }
  const result = enabled ? target.insert(original) : original;
  const resultChecksum = checksum(Buffer.from(result));
  return { key, file, bytes, text, result, originalChecksum, resultChecksum, patched: result !== original,
    changed: result !== text || expected !== resultChecksum || (result !== original && !owned) };
}
function inspect(appRoot, enabled = true, source = __dirname) {
  appRoot = fs.realpathSync(appRoot);
  const relative = candidates.find(name => fs.existsSync(path.join(appRoot, name)));
  if (!relative) fail('workbench HTML was not found.');
  const productPath = path.join(appRoot, 'product.json');
  const receiptPath = path.join(appRoot, 'editorlm-copilot-rtl.json');
  const productBytes = fs.readFileSync(productPath);
  const product = JSON.parse(productBytes);
  const receiptBytes = readOptional(receiptPath);
  const receipt = receiptBytes ? JSON.parse(receiptBytes) : undefined;
  // VS Code integrity paths are relative to out/, not appRoot.
  const html = plan(appRoot, relative.slice(4), htmlTarget, product, receipt, enabled, true);
  const bundle = plan(appRoot, bundleKey, bundleTarget, product, receipt, enabled, false);
  const files = [html, bundle].filter(Boolean);
  for (const [name, digest] of Object.entries(product.checksums)) {
    if (files.some(f => f.key === name)) continue;
    const file = path.resolve(appRoot, 'out', name);
    if (!file.startsWith(path.join(appRoot, 'out') + path.sep) || checksum(fs.readFileSync(file)) !== digest) {
      fail(`another VS Code file failed integrity verification: ${name}`);
    }
  }
  const checksums = { ...product.checksums };
  for (const f of files) checksums[f.key] = f.resultChecksum;
  const nextProduct = { ...product, checksums };
  const nextReceipt = { schemaVersion: 2, commit: product.commit, files: Object.fromEntries(files.filter(f => f.patched)
    .map(f => [f.key, { originalChecksum: f.originalChecksum, patchedChecksum: f.resultChecksum }])) };
  // Already-open windows retain the previous injected script. An asset-only
  // upgrade must request the same close/reopen as the initial preparation.
  const assets = path.join(path.dirname(html.file), 'vscode-copilot-rtl');
  const assetsChanged = enabled && !readOptional(path.join(assets, 'copilot-rtl-fix.js'))
    ?.equals(fs.readFileSync(path.join(source, 'rtl-fix.js')));
  return { htmlPath: html.file, productPath, receiptPath, htmlBytes: html.bytes, productBytes, receiptBytes, files,
    result: html.result, nextProduct, nextReceipt, enabled, inputDirection: Boolean(bundle?.patched),
    changed: files.some(f => f.changed) || assetsChanged };
}
function applyUnlocked(appRoot, source = __dirname, enabled = true, config) {
  const plan = inspect(appRoot, enabled, source);
  const assets = path.join(path.dirname(plan.htmlPath), 'vscode-copilot-rtl');
  if (enabled) {
    fs.mkdirSync(assets, { recursive: true });
    for (const [from, to] of [['rtl-fix.js', 'copilot-rtl-fix.js'], ['fonts/Vazirmatn-Variable.woff2', 'Vazirmatn-Variable.woff2']]) {
      const bytes = fs.readFileSync(path.join(source, from));
      const target = path.join(assets, to);
      if (!readOptional(target)?.equals(bytes)) atomic(target, bytes);
    }
    const configPath = path.join(assets, 'copilot-rtl-config.json');
    if (config || !fs.existsSync(configPath)) atomic(configPath, JSON.stringify(config || defaults));
  }
  if (!plan.changed) return false;
  // A second reader/update must not invalidate the checked bytes before commit.
  if (plan.files.some(f => !fs.readFileSync(f.file).equals(f.bytes)) || !fs.readFileSync(plan.productPath).equals(plan.productBytes)) fail('VS Code changed during preparation.');
  const written = [];
  try {
    for (const f of plan.files) if (f.result !== f.text) { written.push(f); atomic(f.file, Buffer.from(f.result)); }
    atomic(plan.productPath, JSON.stringify(plan.nextProduct, null, '\t') + '\n');
    if (enabled) atomic(plan.receiptPath, JSON.stringify(plan.nextReceipt, null, 2) + '\n');
    else fs.rmSync(plan.receiptPath, { force: true });
  } catch (error) {
    for (const f of written) atomic(f.file, f.bytes);
    atomic(plan.productPath, plan.productBytes);
    if (plan.receiptBytes) atomic(plan.receiptPath, plan.receiptBytes);
    else fs.rmSync(plan.receiptPath, { force: true });
    throw error;
  }
  return true;
}
function apply(appRoot, source = __dirname, enabled = true, config) {
  if (process.platform === 'darwin') fail('Copilot RTL cannot modify the signed VS Code application on macOS.');
  const lockPath = path.join(fs.realpathSync(appRoot), 'editorlm-copilot-rtl.lock');
  let lock;
  try {
    lock = fs.openSync(lockPath, 'wx');
    return applyUnlocked(appRoot, source, enabled, config);
  } finally {
    if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockPath); }
  }
}
module.exports = { inspect, apply, checksum, block, bundleKey, hook };
if (require.main === module) {
  try {
    const [action, appRoot] = process.argv.slice(2);
    if (!appRoot || !['--check', '--prepare'].includes(action)) fail('usage: patch.cjs --check|--prepare APP_ROOT');
    if (action === '--check') process.exitCode = inspect(appRoot).changed ? 3 : 0;
    else { apply(appRoot); console.log('Copilot RTL prepared; all VS Code integrity entries verified.'); }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
