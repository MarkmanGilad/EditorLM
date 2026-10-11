// Browser-only preparation for the pinned code-server distribution.
// Reuses EditorLM's maintained RTL script and Monaco input hook; no CSP relaxation.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const rtl = require('../../vendor/copilot-rtl/patch.cjs');
const folderPicker = require('./cloud-folder-picker.cjs');
const relative = 'out/vs/code/browser/workbench/';
const baseline = {
  'workbench.html': '1191a959bed0e18c9d4bc3e33229eacdeb765f9e6650f8099ae2db1d7bf36170',
  'workbench.js': 'b7f523084e197c272bc968d4c99c8cb9c6fa5f5191627e44291393ab28945040',
};
const distributions = {
  'ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf': baseline,
  '8b41915d25547e2edd553bab03ea4cbd621f98c5': {
    'workbench.html': '2bc720cb830cac1b75193cf16cb42f5bc583cc6e5b8546b2e02b795d23ec10ab',
    'workbench.js': '5adda0751dea27657788e05f4ddd2afdcd34f8cd08369c8c814e6fc8ebd1af3f',
  },
};
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const injection = '<!-- EDITORLM-CLOUD-RTL -->\n<script nonce="{{WORKBENCH_SCRIPT_NONCE}}" src="{{WORKBENCH_WEB_BASE_URL}}/out/vs/code/browser/workbench/vscode-copilot-rtl/copilot-rtl-fix.js"></script>\n';
function prepareUnlocked(appRoot, source) {
  const product = JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json'), 'utf8'));
  const baseline = distributions[product.commit];
  if (!baseline || product.checksums) throw Error('Unrecognized browser distribution; no files changed');
  const receiptPath = path.join(appRoot, 'editorlm-cloud-rtl.json');
  const receipt = fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : undefined;
  const originals = {};
  for (const [name, expected] of Object.entries(baseline)) {
    const bytes = fs.readFileSync(path.join(appRoot, relative, name));
    let text = bytes.toString('utf8');
    if (hash(bytes) !== expected) {
      if (receipt?.files?.[name]?.patched !== hash(bytes) || receipt.files[name].original !== expected) throw Error('Browser file changed outside the RTL patch: ' + name);
      text = name.endsWith('.html') ? text.replace(injection, '').replace(/workbench\.js\?editorlmRtl=[a-f0-9]+/, 'workbench.js') : text.replace(/\/\*EDITORLM-RTL-INPUT\*\/.*?\/\*EDITORLM-RTL-INPUT-END\*\//g, '');
      text = folderPicker.strip(text);
      if (hash(text) !== expected) throw Error('Cannot recover original browser bytes: ' + name);
    }
    originals[name] = text;
  }
  const matches = [...originals['workbench.js'].matchAll(/_getTextDirection\(([A-Za-z_$][\w$]*),[A-Za-z_$][\w$]*\)\{/g)];
  if (matches.length !== 1) throw Error('Unknown Monaco input shape');
  const match = matches[0], at = match.index + match[0].length;
  const patched = {
    'workbench.html': originals['workbench.html'].replace('</head>', injection + '</head>'),
    'workbench.js': originals['workbench.js'].slice(0, at) + rtl.hook(match[1]) + originals['workbench.js'].slice(at),
  };
  patched['workbench.js'] = folderPicker.patch(patched['workbench.js']);
  // code-server serves commit-named assets with an immutable cache policy.
  // Give our changed bundle its own URL so existing browsers load the input hook.
  patched['workbench.html'] = patched['workbench.html'].replace('workbench.js"', 'workbench.js?editorlmRtl=' + hash(patched['workbench.js']) + '"');
  let script = fs.readFileSync(path.join(source, 'rtl-fix.js'), 'utf8');
  const assetSetting = "const ASSET_FOLDER = './vscode-copilot-rtl';";
  if (!script.includes(assetSetting)) throw Error('Unknown RTL asset path declaration');
  script = script.replace(assetSetting, "const ASSET_FOLDER = new URL('.', document.currentScript.src).href.replace(/\\/$/, '');");
  const folder = path.join(appRoot, relative, 'vscode-copilot-rtl');
  const writes = new Map([
    [path.join(folder, 'copilot-rtl-fix.js'), script],
    [path.join(folder, 'Vazirmatn-Variable.woff2'), fs.readFileSync(path.join(source, 'fonts/Vazirmatn-Variable.woff2'))],
    [path.join(folder, 'LICENSE.txt'), fs.readFileSync(path.join(source, 'LICENSE.txt'))],
    ...Object.entries(patched).map(([name, text]) => [path.join(appRoot, relative, name), text]),
    [receiptPath, JSON.stringify({ version: 1, files: Object.fromEntries(Object.entries(patched).map(([name, text]) => [name, { original: baseline[name], patched: hash(text) }])), rtlScript: hash(script) }, null, 2)],
  ]);
  const configPath = path.join(folder, 'copilot-rtl-config.json');
  if (!fs.existsSync(configPath)) writes.set(configPath, JSON.stringify({ direction: 'auto', fontFamily: 'Vazirmatn', fontSize: 13, lineHeight: 1.6 }));
  const previous = new Map([...writes.keys()].map(file => [file, fs.existsSync(file) ? fs.readFileSync(file) : undefined]));
  const written = [];
  fs.mkdirSync(folder, { recursive: true });
  try {
    for (const [file, bytes] of writes) {
      if (previous.get(file)?.equals(Buffer.from(bytes))) continue;
      atomic(file, bytes);
      written.push(file);
    }
  } catch (error) {
    for (const file of written.reverse()) {
      if (previous.get(file)) atomic(file, previous.get(file));
      else fs.unlinkSync(file);
    }
    throw error;
  }
  return { inputHook: true, assetUrlFromScript: true, patchedFiles: Object.keys(patched) };
}
function atomic(file, bytes) {
  const temporary = file + '.editorlm-rtl-' + crypto.randomUUID();
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o644 });
    fs.chmodSync(temporary, 0o644);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
function prepare(appRoot, source = path.resolve(__dirname, '../../vendor/copilot-rtl')) {
  const lockPath = path.join(fs.realpathSync(appRoot), 'editorlm-cloud-rtl.lock');
  let lock;
  try {
    lock = fs.openSync(lockPath, 'wx');
    return prepareUnlocked(appRoot, source);
  } finally {
    if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockPath); }
  }
}
module.exports = { prepare, baseline, distributions };
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2])));
