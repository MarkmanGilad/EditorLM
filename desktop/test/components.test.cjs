'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {generateKeyPairSync} = require('node:crypto');
const {build} = require('../package_components.cjs');
const {components, validateEnvelope, prepareComponent} = require('../access/updates.cjs');

test('signed snapshots apply on startup, reject incomplete downloads and roll back failed activation',async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-update-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const builtin = path.join(dir,'builtin'), core = path.join(builtin,'editorlm');
  await fs.mkdir(core,{recursive:true});
  await fs.writeFile(path.join(core,'package.json'),JSON.stringify({publisher:'editorlm',name:'editorlm',version:'1.0.0'}));
  const {privateKey,publicKey} = generateKeyPairSync('ed25519');
  const keys = [{id:'test',publicKey:publicKey.export({format:'pem',type:'spki'})}];
  const platform = process.platform === 'darwin' ? 'macos' : 'windows';
  const context = {base:'0.9.0',platform,userData:path.join(dir,'profile'),builtin,origin:'https://account.example',access:'test',keys};
  let release, version, mode = 'ok', grants = 0;
  async function issue(v,minBase='0.9.0') {
    version=v;
    await fs.writeFile(path.join(core,'feature.txt'),v);
    release = await build({platform,version,minBase,directories:[core],key:privateKey,keys});
    return release.envelope;
  }
  const original = global.fetch;
  t.after(() => {global.fetch = original;});
  global.fetch = async (url, options) => {
    if (String(url).startsWith(context.origin)) {
      grants++;
      assert.equal(options.headers.Authorization,'Bearer test');
      const location = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' + version + '/' + platform + '/EditorLM-Components-' + version + '.json.gz?sp=r&sr=b&spr=https';
      return new Response(null,{status:303,headers:{location}});
    }
    assert.equal(options.headers,undefined);
    if (mode === 'interrupt') throw Error('Interrupted');
    const bytes = Buffer.from(release.archive);
    if (mode === 'corrupt') bytes[0] ^= 1;
    return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
  };
  const apply = envelope => components({...context,envelope});
  for (const v of ['0.8.0','0.9.0']) {
    const old = await issue(v, '0.8.0');
    assert.equal((await apply(old)).folder, undefined);
    assert.equal(grants, 0, 'A new full installer must not activate an older component release');
  }
  const first = await issue('1.0.0');
  const chosen = await apply(first);
  assert.equal(await fs.readFile(path.join(chosen.folder,'editorlm.editorlm','package.json'),'utf8'), await fs.readFile(path.join(core,'package.json'),'utf8'));
  await chosen.confirm();
  assert.equal((await apply(first)).folder,chosen.folder);
  const second = await issue('1.1.0');
  const other = generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  assert.throws(() => validateEnvelope(second,[{id:'test',publicKey:other}],platform),/signature/);
  const bad = {...second,signature:'A'.repeat(86)};
  assert.equal((await apply(bad)).folder,chosen.folder);
  for (mode of ['interrupt','corrupt']) assert.equal((await apply(second)).folder,chosen.folder);
  mode='ok';
  const manifest = validateEnvelope(second, keys, platform);
  const pointer = path.join(context.userData, 'User', 'globalStorage', 'editorlm.editorlm', 'desktop-components', context.base, 'active.json');
  const initialPointer = await fs.readFile(pointer, 'utf8');
  const cached = await prepareComponent({...context, manifest});
  assert.equal(await fs.readFile(pointer, 'utf8'), initialPointer, 'Manual download leaves running extensions active');
  const good = await fs.readFile(cached);
  const damaged = Buffer.from(good);
  damaged[0] ^= 1;
  await fs.writeFile(cached, damaged);
  mode = 'interrupt';
  assert.equal((await apply(second)).folder, chosen.folder, 'A damaged cached archive cannot be activated');
  await fs.writeFile(cached, good);
  const beforeRestart = grants;
  const pending = await apply(second);
  assert.equal(grants, beforeRestart, 'Restart applies the verified download without fetching twice');
  await assert.rejects(fs.stat(cached), {code:'ENOENT'});
  assert.notEqual(pending.folder,chosen.folder);
  const pendingPointer = await fs.readFile(pointer, 'utf8');
  const peer = await components({...context, envelope:second, readOnly:true});
  assert.equal(peer.folder, pending.folder);
  await peer.confirm();
  assert.equal(await fs.readFile(pointer, 'utf8'), pendingPointer, 'A second open cannot confirm or roll back a pending update');
  // A window already using the original directory retains all of its files.
  assert.ok(await fs.stat(path.join(chosen.folder,'editorlm.editorlm','package.json')));
  const restored = await apply(second);
  assert.equal(restored.folder,chosen.folder);
  const required = await issue('1.2.0','3.0.0');
  const before=grants;
  assert.equal((await apply(required)).needsBase,true);
  assert.equal(grants,before);
  const approved = require('../access/agents.json');
  const settings = path.join(context.userData,'User','settings.json');
  await fs.writeFile(settings, '{"custom":"keep"}');
  version='1.3.0'; mode='ok';
  release = await build({platform,version,minBase:context.base,directories:[],agents:approved,key:privateKey,keys});
  const updated = await apply(release.envelope);
  assert.equal(updated.version,version);
  const agentPath = path.join(updated.folder,'.agent-versions.json');
  assert.deepEqual(JSON.parse(await fs.readFile(agentPath,'utf8')), approved);
  assert.equal(await fs.realpath(path.join(updated.folder,'editorlm')), await fs.realpath(core));
  const peerUpdate = await components({...context, readOnly:true});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(peerUpdate.folder,'.agent-versions.json'),'utf8')),approved);
  await updated.confirm();
  const afterUpdate = grants;
  assert.equal((await apply(release.envelope)).folder, updated.folder);
  assert.equal(grants,afterUpdate, 'Reopening a verified agent snapshot needs no additional download');
  await assert.rejects(build({platform,version,minBase:context.base,directories:[],agents:[approved[0]],key:privateKey,keys}),/agent versions/);
  assert.equal(await fs.readFile(settings,'utf8'),'{"custom":"keep"}');
});
