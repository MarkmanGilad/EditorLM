'use strict';
// First core + Office snapshot (--from-base), no previous component archive.
// Run via scripts/test-report.cjs in a disposable native test environment:
//   node desktop/test/verify-component-from-base.cjs <resources/app> <base> <target>
//     <archive.gz> <sha256> --reviewed-files <independent.json> <independent-sha256>
// Generate the file list separately with reviewed-component-files.cjs from the
// reviewed staging directories. Never derive it from the archive being tested.
const assert = require('node:assert/strict');
const {createHash, generateKeyPairSync, sign} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const {basename, join, resolve} = require('node:path');
const {gunzipSync} = require('node:zlib');
const {completeSnapshot} = require('../component_continuity.cjs');
const {collect, verifyTransition, verifyInstalled} = require('./reviewed-component-files.cjs');

const core = 'editorlm.editorlm', office = 'editorlm.office-open-xml-viewer';
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// The packaged core lives under "editorlm", unlike the component snapshot.
// Compare replacements against the actual base, including its public descriptors.
function baseFiles(builtin) {
  const roots = new Map([[core, join(builtin,'editorlm')], [office, join(builtin,office)]]);
  const baseline = collect([...roots.values()]);
  const rows = baseline.extensions.flatMap(({id,files}) => files.map(({path,sha256,executable}) => {
    const bytes = fs.readFileSync(join(roots.get(id),path.slice(id.length+1)));
    assert.equal(sha(bytes),sha256,'Base changed during inventory');
    return {path,executable,data:bytes.toString('base64')};
  }));
  return {baseline,rows};
}

function checkCatalog(builtin, folder, expected) {
  verifyInstalled(folder,expected);
  const names = new Set([core,office]);
  for (const item of fs.readdirSync(builtin,{withFileTypes:true})) {
    if (!item.isDirectory() || item.name === 'editorlm' || item.name === office) continue;
    const linked = join(folder,item.name);
    assert(fs.lstatSync(linked).isSymbolicLink(),'Missing reference to '+item.name);
    assert.equal(fs.realpathSync(linked),fs.realpathSync(join(builtin,item.name)));
    names.add(item.name);
  }
  assert.deepEqual(new Set(fs.readdirSync(folder)),names,'Duplicate or unexpected system extension');
  return names.size;
}

async function main() {
  const [application,base,target,file,digest,flag,list,checksum] = process.argv.slice(2);
  assert(process.argv.length === 10 && flag === '--reviewed-files' && /^[a-f0-9]{64}$/.test(checksum),
    'Expected app, base, target, archive, SHA-256, --reviewed-files, list and independent SHA-256');
  const tmp = fs.realpathSync(os.tmpdir());
  assert(process.env.EDITORLM_TEST_REPORT && /^elm-[a-zA-Z0-9]+$/.test(basename(tmp)) && !/dropbox/i.test(tmp),
    'Run through scripts/test-report.cjs');
  const platform = {win32:'windows',darwin:'macos'}[process.platform];
  assert(platform,'Run on a native Desktop test host');
  const app = resolve(application), access = join(app,'out','editorlm-access'), builtin = join(app,'extensions');
  const tools = require(join(access,'updates.cjs'));
  assert.equal(json(join(access,'product-version.json')).version,base);
  assert.equal(json(join(builtin,'editorlm','package.json')).version,base);
  assert(tools.compare(target,base)>0,'Component must advance the installed base');
  const archive = fs.readFileSync(file);
  assert.equal(sha(archive),digest,'Wrong candidate archive');
  const bundle = JSON.parse(gunzipSync(archive,{maxOutputLength:384*1024**2}));
  assert.equal(bundle.format,1);
  assert.equal(bundle.agents,undefined,'Unexpected agent change');
  assert(Array.isArray(bundle.files) && bundle.files.length<=25000);
  const receipt = {file:list,sha256:checksum};
  const {baseline,rows} = baseFiles(builtin);
  const expected = verifyTransition(rows,bundle.files,receipt);
  assert.deepEqual(expected.extensions.map(e=>e.id),[core,office]);
  assert.equal(expected.extensions[0].version,target);
  const oldOffice = json(join(builtin,office,'package.json')).version;
  assert(tools.compare(expected.extensions[1].version,oldOffice)>0,'Expected an updated Office viewer');
  // Exercise the same complete-replacement checks used when packaging from base.
  completeSnapshot({previous:null,version:target,minBase:base,platform},bundle.files);

  // Test keys exist only in this process. The original installation must reject
  // this envelope. All bytes are already cached, so no token or grant is used.
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const keys = [{id:'fixture',publicKey:publicKey.export({format:'pem',type:'spki'})}];
  const manifest = {kind:'editorlm.desktop-components.v1',platform,version:target,minBase:base,
    bytes:archive.length,sha256:digest};
  const payload = Buffer.from(JSON.stringify(manifest));
  const envelope = {keyId:keys[0].id,payload:payload.toString('base64url'),
    signature:sign(null,payload,privateKey).toString('base64url')};
  assert.deepEqual(tools.validateEnvelope(envelope,keys,platform),manifest);
  const installedKeys = json(join(access,'component-trust.json')).keys;
  assert(installedKeys.length);
  assert.throws(()=>tools.validateEnvelope(envelope,installedKeys,platform),/signature/);

  const root = fs.mkdtempSync(join(tmp,'first-component-'));
  const originalFetch = global.fetch;
  let requests = 0;
  global.fetch = async () => { requests++; throw Error('Unexpected network request'); };
  try {
    for (const round of ['confirm','rollback']) {
      const userData = join(root,round);
      const options = {base,userData,builtin,keys,platform};
      const store = tools.componentRoot(userData,base), pointer = join(store,'active.json');
      assert.equal((await tools.components(options)).folder,undefined);
      assert(!fs.existsSync(pointer),'Expected a clean base');
      const file = join(store,digest+'.gz');
      fs.writeFileSync(file,archive,{flag:'wx'});
      const state = await tools.components({...options,envelope});
      assert.equal(state.folder,join(store,digest));
      assert.equal(state.version,target);
      assert(!fs.existsSync(file),'Pre-staged archive was not consumed');
      assert.equal(json(pointer).pending,true);
      assert.equal(json(pointer).previous,null);
      const entries = checkCatalog(builtin,state.folder,expected);
      if (round === 'confirm') {
        // Only a lifecycle test. This is not an editor-issued /ready signal.
        await state.confirm();
        assert.equal(json(pointer).pending,false);
        const reopened = await tools.components(options);
        assert.equal(reopened.folder,state.folder);
        assert.equal(checkCatalog(builtin,reopened.folder,expected),entries);
      } else {
        // Inject one leftover only in the disposable, non-linked Office copy.
        const stale = join(state.folder,office,'unreviewed-worker.js');
        fs.writeFileSync(stale,'stale',{flag:'wx'});
        assert.throws(()=>verifyInstalled(state.folder,expected),/Stale, missing or altered/);
        const recovered = await tools.components({...options,envelope});
        assert.equal(recovered.folder,undefined);
        assert.equal(recovered.rejected,digest);
        assert.equal(json(pointer).pending,false);
      }
    }
    assert.equal(requests,0);
    assert.deepEqual(collect([join(builtin,'editorlm'),join(builtin,office)]),baseline,'Base extensions changed');
    console.log(JSON.stringify({platform,base,target,digest,reviewedFiles:checksum,files:bundle.files.length,
      requests,fixtureKeys:true,manualConfirmation:true,editorReadyTested:false,reopened:true,rollbackToBase:true}));
  } finally {
    global.fetch = originalFetch;
    await fs.promises.rm(root,{recursive:true,force:true,maxRetries:5});
  }
}

main().catch(error => {console.error(error.stack || error);process.exitCode = 1;});
