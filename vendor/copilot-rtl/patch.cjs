// EditorLM compatibility layer for NabiKAZ Copilot RTL 2.3.0 (GPL-3.0-only).
// Keep every VS Code integrity entry; update only the deliberately patched HTML.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const candidates = [
  'out/vs/code/electron-sandbox/workbench/workbench.html',
  'out/vs/code/electron-sandbox/workbench/workbench.esm.html',
  'out/vs/code/electron-browser/workbench/workbench.html',
];
const block = '<!-- COPILOT-RTL-PATCH:START -->\n<script src="./vscode-copilot-rtl/copilot-rtl-fix.js"></script>\n<!-- COPILOT-RTL-PATCH:END -->\n';
const checksum = bytes => createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
const defaults = { direction: 'auto', fontFamily: 'Vazirmatn', fontSize: 13, lineHeight: 1.6 };
function fail(message) { throw new Error(`Copilot RTL: ${message}`); }
function readOptional(file) { try { return fs.readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; } }
function atomic(file, bytes) {
  const tmp = `${file}.editorlm-${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: readOptional(file) ? fs.statSync(file).mode & 0o777 : 0o644 }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
function inspect(appRoot, enabled = true, source = __dirname) {
  appRoot = fs.realpathSync(appRoot);
  const relative = candidates.find(name => fs.existsSync(path.join(appRoot, name)));
  if (!relative) fail('workbench HTML was not found.');
  const htmlPath = path.join(appRoot, relative);
  const productPath = path.join(appRoot, 'product.json');
  const receiptPath = path.join(appRoot, 'editorlm-copilot-rtl.json');
  const htmlBytes = fs.readFileSync(htmlPath);
  const productBytes = fs.readFileSync(productPath);
  const html = htmlBytes.toString('utf8');
  const product = JSON.parse(productBytes);
  // VS Code integrity paths are relative to out/, not appRoot.
  const key = relative.slice(4);
  const expected = product.checksums?.[key];
  if (typeof expected !== 'string') fail('the original HTML integrity entry is missing; reinstall VS Code.');
  const hasBlock = html.includes(block);
  const original = hasBlock ? html.replace(block, '') : html;
  if (original.includes('COPILOT-RTL-PATCH:')) fail('unrecognized or duplicate RTL modification.');
  const originalChecksum = checksum(Buffer.from(original));
  const currentChecksum = checksum(htmlBytes);
  const receiptBytes = readOptional(receiptPath);
  const receipt = receiptBytes ? JSON.parse(receiptBytes) : undefined;
  const owned = receipt?.schemaVersion === 1 && receipt.commit === product.commit && receipt.file === key
    && receipt.originalChecksum === originalChecksum && receipt.patchedChecksum === currentChecksum;
  // Accept a pristine installation or the exact upstream 2.3.0 block, whose
  // stripped bytes still match Microsoft's original checksum. Never bless an
  // unknown edit merely because an HTML marker or an old backup is present.
  if (expected !== originalChecksum && !(hasBlock && owned && expected === currentChecksum)) {
    fail('unexpected workbench modification; no integrity metadata was changed.');
  }
  for (const [name, digest] of Object.entries(product.checksums)) {
    if (name === key) continue;
    const file = path.resolve(appRoot, 'out', name);
    if (!file.startsWith(path.join(appRoot, 'out') + path.sep) || checksum(fs.readFileSync(file)) !== digest) {
      fail(`another VS Code file failed integrity verification: ${name}`);
    }
  }
  if (!original.includes('</head>')) fail('unsupported workbench HTML.');
  const result = enabled ? original.replace('</head>', block + '</head>') : original;
  const resultChecksum = checksum(Buffer.from(result));
  const nextProduct = { ...product, checksums: { ...product.checksums, [key]: resultChecksum } };
  const nextReceipt = { schemaVersion: 1, commit: product.commit, file: key, originalChecksum, patchedChecksum: resultChecksum };
  // Already-open windows retain the previous injected script. An asset-only
  // upgrade must request the same close/reopen as the initial preparation.
  const assets = path.join(path.dirname(htmlPath), 'vscode-copilot-rtl');
  const assetsChanged = enabled && !readOptional(path.join(assets, 'copilot-rtl-fix.js'))
    ?.equals(fs.readFileSync(path.join(source, 'rtl-fix.js')));
  return { htmlPath, productPath, receiptPath, htmlBytes, productBytes, receiptBytes,
    result, nextProduct, nextReceipt, enabled,
    changed: result !== html || expected !== resultChecksum || (enabled && !owned) || assetsChanged };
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
  if (!fs.readFileSync(plan.htmlPath).equals(plan.htmlBytes) || !fs.readFileSync(plan.productPath).equals(plan.productBytes)) fail('VS Code changed during preparation.');
  try {
    atomic(plan.htmlPath, plan.result);
    atomic(plan.productPath, JSON.stringify(plan.nextProduct, null, '\t') + '\n');
    if (enabled) atomic(plan.receiptPath, JSON.stringify(plan.nextReceipt, null, 2) + '\n');
    else fs.rmSync(plan.receiptPath, { force: true });
  } catch (error) {
    atomic(plan.htmlPath, plan.htmlBytes);
    atomic(plan.productPath, plan.productBytes);
    if (plan.receiptBytes) atomic(plan.receiptPath, plan.receiptBytes);
    else fs.rmSync(plan.receiptPath, { force: true });
    throw error;
  }
  return true;
}
function apply(appRoot, source = __dirname, enabled = true, config) {
  const lockPath = path.join(fs.realpathSync(appRoot), 'editorlm-copilot-rtl.lock');
  let lock;
  try {
    lock = fs.openSync(lockPath, 'wx');
    return applyUnlocked(appRoot, source, enabled, config);
  } finally {
    if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockPath); }
  }
}
module.exports = { inspect, apply, checksum, block };
if (require.main === module) {
  try {
    const [action, appRoot] = process.argv.slice(2);
    if (!appRoot || !['--check', '--prepare'].includes(action)) fail('usage: patch.cjs --check|--prepare APP_ROOT');
    if (action === '--check') process.exitCode = inspect(appRoot).changed ? 3 : 0;
    else { apply(appRoot); console.log('Copilot RTL prepared; all VS Code integrity entries verified.'); }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
