// Cloud-only URL choice; Claude retains its native code exchange and credentials.
'use strict';
const crypto = require('node:crypto');
const assets = require('./cloud-codex-login.cjs');
const version = '2.1.292';
const relative = `extensions/anthropic.claude-code-${version}/extension.js`;
const originalHash = 'f45e0797b9d683af3c066e9f86e6342a1be2b5b83c434908798c172e18ba31b7';
const before = 'await xF(this.openURL(W),Q)';
const after = 'await xF(this.openURL(Y),Q)';
const releases = [
  { version, relative, originalHash, before, after },
  { version: '2.1.294', relative: 'extensions/anthropic.claude-code-2.1.294/extension.js',
    originalHash: '12db3415ac3fcc4d27892299b8d1f0b4e34773fbd0ffc25997d947239935fc56', before, after },
  { version: '2.1.295', relative: 'extensions/anthropic.claude-code-2.1.295/extension.js',
    originalHash: '23f91879a93db01805307472aeb648ebd0b4b06ee625aa6cfe5dca724ae1c902',
    before: 'await vD(this.openURL(W),Q)', after: 'await vD(this.openURL(Y),Q)' },
  { version: '2.1.296', relative: 'extensions/anthropic.claude-code-2.1.296/extension.js',
    originalHash: '1ce72af34e8df9d4545a645d5d0d7f225dfad54b88f93fe9b7942416a3f32353',
    before: 'await wL(this.openURL(W),Q)', after: 'await wL(this.openURL(Y),Q)' },
  { version: '2.1.331', relative: 'extensions/anthropic.claude-code-2.1.331/extension.js',
    originalHash: '9dead0c8f6970cb4120bd002ee1eb2b10d025677941e4fc19c7162c67f3f25fa',
    before: 'await bh(this.openURL(s),n)', after: 'await bh(this.openURL(o),n)' },
];
const injected = after => '/*EDITORLM-CLOUD-CLAUDE-LOGIN*/' + after + '/*EDITORLM-CLOUD-CLAUDE-LOGIN-END*/';
function strip(text) {
  for (const release of releases) text = text.replaceAll(injected(release.after), release.before);
  return text;
}
function activity(text) {
  return text.includes('/*EDITORLM-CLAUDE-ACTIVITY-') ? require('./cloud-claude-activity.cjs') : null;
}
function patch(text) {
  const adapter = activity(text);
  const original = strip(adapter ? adapter.strip(text) : text);
  const release = releases.find(release => crypto.createHash('sha256').update(original).digest('hex') === release.originalHash);
  if (!release || original.split(release.before).length !== 2) {
    throw Error('Unknown pinned Claude login bundle; no files changed');
  }
  const patched = original.replace(release.before, injected(release.after));
  return adapter ? adapter.patch(patched) : patched;
}
function prepare(root) {
  const fs = require('node:fs'), path = require('node:path');
  const registryFile = path.join(root, 'extensions-manifest.json');
  const registry = fs.existsSync(registryFile) ? JSON.parse(fs.readFileSync(registryFile)) : null;
  const selected = registry ? registry.find(item => item.id.toLowerCase() === 'anthropic.claude-code')?.version : version;
  const release = releases.find(item => item.version === selected);
  if (!release) throw Error('Unknown registered Claude version; no files changed');
  const versionPatch = text => {
    const adapter = activity(text);
    if (crypto.createHash('sha256').update(strip(adapter ? adapter.strip(text) : text)).digest('hex') !== release.originalHash) {
      throw Error('Claude version and login bundle disagree; no files changed');
    }
    return patch(text);
  };
  return assets.prepare(root, { ...release, publisher: 'anthropic', name: 'claude-code', patch: versionPatch, method: 'native-manual-code' });
}
module.exports = { patch, strip, prepare, relative, originalHash, releases };
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2])));
