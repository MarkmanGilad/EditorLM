// Cloud-only URL choice; Claude retains its native code exchange and credentials.
'use strict';
const crypto = require('node:crypto');
const assets = require('./cloud-codex-login.cjs');
const version = '2.1.292';
const relative = `extensions/anthropic.claude-code-${version}/extension.js`;
const originalHash = 'f45e0797b9d683af3c066e9f86e6342a1be2b5b83c434908798c172e18ba31b7';
const before = 'await xF(this.openURL(W),Q)';
const after = 'await xF(this.openURL(Y),Q)';
const injected = '/*EDITORLM-CLOUD-CLAUDE-LOGIN*/' + after + '/*EDITORLM-CLOUD-CLAUDE-LOGIN-END*/';
function strip(text) { return text.replaceAll(injected, before); }
function patch(text) {
  const original = strip(text);
  if (crypto.createHash('sha256').update(original).digest('hex') !== originalHash || original.split(before).length !== 2) {
    throw Error('Unknown pinned Claude login bundle; no files changed');
  }
  return original.replace(before, injected);
}
function prepare(root) {
  return assets.prepare(root, { version, relative, publisher: 'anthropic', name: 'claude-code', patch, method: 'native-manual-code' });
}
module.exports = { patch, strip, prepare, relative, originalHash };
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2])));
