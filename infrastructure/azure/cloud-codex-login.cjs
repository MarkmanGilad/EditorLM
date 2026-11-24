// Cloud-only adapter for the pinned native Codex panel; authentication stays upstream.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const version = '26.5908.31748';
const relative = `extensions/openai.chatgpt-${version}/webview/assets/login-route-443f90146150.js`;
const originalHash = '861fec05388fa8c861249434a784733dc7d4efcc5d2dcfd8e97491d7f043839b';
const start = '/*EDITORLM-CLOUD-CODEX-LOGIN*/', end = '/*EDITORLM-CLOUD-CODEX-LOGIN-END*/';
const replacements = [
  ['let U=H,W=', 'H=(0,$.jsx)(Re,{isPrimary:!0,handleChatGptSignIn:I,isChatGptSignInPending:d});let U=H,W='],
  ['children:[U,!d&&(0,$.jsx)(Ue,{setApiKeyValue:x,defaultApiKeyFromEnv:v,setIsApiKeySignInVisible:h}),!d&&(0,$.jsx)(Ve,{isVisible:g,onToggle:()=>{_(Le)},children:(0,$.jsx)(Be,{handleChatGptDeviceCodeSignIn:I})})]', 'children:[U]'],
  ['id:`codex.loggedOut.signIn`,defaultMessage:`Sign in with ChatGPT`', 'id:`codex.loggedOut.signInWithDeviceCode`,defaultMessage:`Use device code`'],
];
const releases = [
  { version, relative, originalHash, replacements },
  { version: '26.1002.51308', relative: 'extensions/openai.chatgpt-26.1002.51308/webview/assets/login-route-662c6b7efbf3.js',
    originalHash: '235bbe7bff40185fced03b884c33dcb5151f8698dba508c36238d1a94f7aeee3', replacements: [
      ['let de=W,G=', 'W=(0,$.jsx)(Je,{isPrimary:!0,handleChatGptSignIn:L,isChatGptSignInPending:p});let de=W,G='],
      ['children:[de,!p&&(0,$.jsx)($e,{setApiKeyValue:D,defaultApiKeyFromEnv:b,setIsApiKeySignInVisible:g}),!p&&(0,$.jsx)(Ze,{isVisible:_,onToggle:()=>{y(qe)},children:(0,$.jsx)(Xe,{handleChatGptDeviceCodeSignIn:L})})]', 'children:[de]'],
      replacements[2],
    ] },
  { version: '26.1007.21434', relative: 'extensions/openai.chatgpt-26.1007.21434/webview/assets/login-route-1a1a70c2367b.js',
    originalHash: 'd5fc6ad0837000b743489685335482fa29b81735bef5aaf6f0443a7f10e6be31', replacements: [
      ['let W=U,G=', 'U=(0,$.jsx)(Je,{isPrimary:!0,handleChatGptSignIn:L,isChatGptSignInPending:p});let W=U,G='],
      ['children:[W,!p&&(0,$.jsx)($e,{setApiKeyValue:C,defaultApiKeyFromEnv:b,setIsApiKeySignInVisible:g}),!p&&(0,$.jsx)(Ze,{isVisible:_,onToggle:()=>{v(qe)},children:(0,$.jsx)(Xe,{handleChatGptDeviceCodeSignIn:L})})]', 'children:[W]'],
      replacements[2],
    ] },
  { version: '26.1117.41037', relative: 'extensions/openai.chatgpt-26.1117.41037/webview/assets/login-route-f86f65e061cc.js',
    originalHash: '70b9e09ffeee00ce081d92e3e6d8a789cbdc6246bff2d90c4c888fd4232e8107', replacements: [
      ['let ve=W,G=', 'W=(0,$.jsx)(we,{handleChatGptDeviceCodeSignIn:le});let ve=W,G='],
      ['children:[ve,!m&&(0,$.jsx)(Ee,{setApiKeyValue:A,setIsApiKeySignInVisible:x}),!m&&(0,$.jsx)(Te,{isVisible:C,onToggle:()=>{T(be)},children:(0,$.jsx)(we,{handleChatGptDeviceCodeSignIn:le})})]', 'children:[ve]'],
    ] },
];
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function strip(text) {
  text = text.replaceAll(start + 'P=F;' + end, '');
  for (const release of releases) for (const [before, after] of release.replacements) text = text.replaceAll(start + after + end, before);
  return text;
}
function patch(text) {
  let result = strip(text);
  const release = releases.find(item => hash(result) === item.originalHash);
  if (!release) throw Error('Unknown pinned Codex login panel; no files changed');
  for (const [before, after] of release.replacements) {
    if (result.split(before).length !== 2) throw Error('Unknown pinned Codex login anchor; no files changed');
    result = result.replace(before, start + after + end);
  }
  return result;
}
function write(file, bytes) {
  const temporary = file + '.editorlm-login-' + crypto.randomUUID();
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o644 });
    fs.chmodSync(temporary, 0o644);
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}
function prepare(root, asset) {
  if (!asset) {
    const registry = path.join(root, 'extensions-manifest.json');
    const selected = fs.existsSync(registry) ? JSON.parse(fs.readFileSync(registry)).find(item => item.id.toLowerCase() === 'openai.chatgpt')?.version : releases[0].version;
    const release = releases.find(item => item.version === selected);
    if (!release) throw Error('Unknown registered cloud Codex version; no files changed');
    const versionPatch = text => {
      if (hash(strip(text)) !== release.originalHash) throw Error('Codex version and login bundle disagree; no files changed');
      return patch(text);
    };
    asset = { ...release, publisher: 'openai', name: 'chatgpt', patch: versionPatch, method: 'native-device-code' };
  }
  const { version, relative, publisher, name, patch: assetPatch, method } = asset;
  root = fs.realpathSync(root);
  const extension = path.join(root, `extensions/${publisher}.${name}-${version}`);
  const identity = JSON.parse(fs.readFileSync(path.join(extension, 'package.json')));
  if (identity.publisher?.toLowerCase() !== publisher || identity.name?.toLowerCase() !== name || identity.version !== version) {
    throw Error('Unknown cloud agent extension; no files changed');
  }
  const file = path.join(root, relative), manifestFile = path.join(root, 'asset-manifest.json');
  const before = fs.readFileSync(file), priorManifest = fs.readFileSync(manifestFile);
  const manifest = JSON.parse(priorManifest), next = Buffer.from(assetPatch(before.toString()));
  const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: next, encoding: 'utf8' });
  if (syntax.status !== 0) throw Error('Cloud agent login syntax invalid; no files changed');
  const entry = manifest.find(item => item.path === relative);
  if (!entry || entry.sha256 !== hash(before) || entry.bytes !== before.length) {
    throw Error('Cloud agent asset manifest mismatch; no files changed');
  }
  if (before.equals(next)) { fs.chmodSync(file, 0o644); return { changed: false, version, method }; }
  entry.sha256 = hash(next); entry.bytes = next.length;
  try { write(file, next); write(manifestFile, JSON.stringify(manifest)); }
  catch (error) { write(file, before); write(manifestFile, priorManifest); throw error; }
  return { changed: true, version, method, sha256: hash(next) };
}
module.exports = { patch, strip, prepare, relative, originalHash, releases };
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2])));
