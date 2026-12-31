'use strict';
// Private QA. Do not select the user's profile, a release key or a network grant.
// Run with scripts/test-report.cjs. Arguments are an installed application resources/app,
// two complete component archives, their SHA-256 values, and optionally a test editor.
// For reviewed viewer replacements append --reviewed-files <file> <independent sha256>.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {join} = path;
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const json = p => JSON.parse(fs.readFileSync(p,'utf8'));
const {verifyTransition,verifyInstalled} = require('./reviewed-component-files.cjs');
const args = process.argv.slice(2);
const flag = args.indexOf('--reviewed-files');
let receipt;
if (flag !== -1) {
  assert(flag >= 5 && args.length === flag+3, 'Expected --reviewed-files <json> <independent-sha256>');
  receipt = {file:args[flag+1],sha256:args[flag+2]};
  args.splice(flag);
}
assert(args.length === 5 || args.length === 6, 'Unexpected candidate check arguments');
const [app,previousFile,previousDigest,candidateFile,candidateDigest,host] = args;

async function main() {
  const tmp=fs.realpathSync(os.tmpdir());
  assert(process.env.EDITORLM_TEST_REPORT && /^elm-[A-Za-z0-9]+$/.test(path.basename(tmp)) && !/dropbox/i.test(tmp));
  assert.equal(process.platform,'win32','This fixture uses the Windows base and its bundled PDFium reader');
  const access=join(app,'out','editorlm-access'), builtin=join(app,'extensions');
  const tools=require(join(access,'updates.cjs')), {refreshBuiltinCache}=require(join(access,'builtin-cache.cjs'));
  const base=json(join(access,'product-version.json')).version;
  const target=json(join(__dirname,'../../package.json')).version;
  assert.equal(json(join(builtin,'editorlm','package.json')).version,base);
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const keys=[{id:'fixture',publicKey:publicKey.export({format:'pem',type:'spki'})}];
  const installedKeys=json(join(access,'component-trust.json')).keys;
  const read = (file,expected) => {
    const bytes=fs.readFileSync(file);
    assert.equal(hash(bytes),expected);
    const bundle=JSON.parse(gunzipSync(bytes,{maxOutputLength:384*1024*1024}));
    const row=bundle.files.find(entry=>entry.path==='editorlm.editorlm/package.json');
    const version=JSON.parse(Buffer.from(row.data,'base64')).version;
    const manifest=(platform)=>({kind:'editorlm.desktop-components.v1',platform,version,minBase:base,
      bytes:bytes.length,sha256:expected});
    const signed=platform=>{
      const payload=Buffer.from(JSON.stringify(manifest(platform)));
      const envelope={keyId:keys[0].id,payload:payload.toString('base64url'),
        signature:crypto.sign(null,payload,privateKey).toString('base64url')};
      assert.deepEqual(tools.validateEnvelope(envelope,keys,platform),manifest(platform));
      assert.throws(()=>tools.validateEnvelope(envelope,keys,platform==='windows'?'macos':'windows'));
      assert.throws(()=>tools.validateEnvelope(envelope,installedKeys,platform));
      return envelope;
    };
    return {bytes,files:bundle.files,version,manifest,windows:signed('windows'),macos:signed('macos')};
  };
  const old=read(previousFile,previousDigest), next=read(candidateFile,candidateDigest);
  assert.equal(next.version,target);
  assert(tools.compare(old.version,base)>0 && tools.compare(target,old.version)>0);
  const expected = verifyTransition(old.files,next.files,receipt);
  const newFiles = new Map(next.files.map(row=>[row.path,row]));
  for (const name of ['integrations/externalPdf.js','shared/issueReport.js','mcp/issueApproval.js',
       'integrations/mcpRuntime.js','sources/azureOcrWork.js','gateway/ocrGatewayClient.js','integrations/schoolMcp.js']) {
    const file='out/src/'+name;
    const packed=newFiles.get('editorlm.editorlm/'+file);
    assert(Buffer.from(packed.data,'base64').equals(fs.readFileSync(join(__dirname,'../..',file))),file);
  }
  const root=fs.mkdtempSync(join(tmp,'component-candidate-')), userData=join(root,'profile');
  const origin='https://test-account.editorlm.com', originalFetch=global.fetch;
  let active=old, platform='windows', transfers=0, blocked=false, corrupt=false;
  const options=()=>({base,builtin,userData,origin,platform,access:'local-test',keys,envelope:active[platform]});
  const pdfReader=join(app,'editorlm-runtime','python','python.exe');
  global.fetch=async (input,init)=>{
    assert(!blocked,'Unexpected second download');
    const url='https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/'+active.version+
      '/'+platform+'/EditorLM-Components-'+active.version+'.json.gz?sp=r&sr=b&spr=https';
    if (String(input)===origin+'/download/components?platform='+platform) {
      assert.equal(init.redirect,'manual');
      assert.equal(init.headers.Authorization,'Bearer local-test');
      return new Response(null,{status:303,headers:{Location:url}});
    }
    assert.equal(String(input),url);
    transfers++;
    const body=Buffer.from(active.bytes);
    if(corrupt) body[100]^=1;
    return new Response(body,{headers:{'Content-Length':String(body.length)}});
  };
  try {
    const initial=await tools.components(options());
    assert.equal(initial.version,old.version);
    await initial.confirm();
    active=next;
    const workbench=host && require('./component-workbench.cjs').createWorkbench(host,root,userData,{pdfReader,builtin});
    const stage=async()=>{
      const progress=[];
      await tools.prepareComponent({...options(),manifest:active.manifest(platform),report:event=>progress.push(event.phase)});
      assert(progress.includes('downloading') && progress.at(-1)==='verified');
      assert.equal((await tools.components({...options(),readOnly:true})).folder,initial.folder);
    };
    if (workbench) await workbench('before',initial.folder,old.version,stage);
    else await stage();
    const state=await tools.components(options());
    assert.equal(state.version,target);
    assert.equal(transfers,2,'Exactly one download for each revision');
    verifyInstalled(state.folder,expected);
    let siblings=0;
    const ids=new Set(next.files.map(row=>row.path.split('/')[0]));
    for(const entry of fs.readdirSync(builtin,{withFileTypes:true})) {
      if(!entry.isDirectory()) continue;
      const dir=join(builtin,entry.name), file=join(dir,'package.json');
      const pkg=fs.existsSync(file)?json(file):{};
      if(ids.has(pkg.publisher+'.'+pkg.name)) continue;
      assert.equal(fs.realpathSync(join(state.folder,entry.name)),fs.realpathSync(dir));
      siblings++;
    }
    assert(siblings>0);
    const run=async(label)=>{
      const ext=join(state.folder,'editorlm.editorlm');
      await refreshBuiltinCache(userData,ext);
      if(workbench) await workbench(label,state.folder,target);
    };
    await run('after');
    await state.confirm();
    blocked=true;
    assert.equal((await tools.components(options())).folder,state.folder);
    await run('reopened');
    verifyInstalled(state.folder,expected);
    assert.equal((await tools.components({...options(),envelope:undefined})).folder,state.folder);
    assert.equal(transfers,2);
    blocked=false;
    const rollback=join(root,'rollback');
    active=old;
    const prior=await tools.components({...options(),userData:rollback});
    await prior.confirm();
    active=next;
    corrupt=true;
    assert.equal((await tools.components({...options(),userData:rollback})).folder,prior.folder);
    corrupt=false;
    const trial=await tools.components({...options(),userData:rollback});
    assert.equal(trial.version,target);
    verifyInstalled(trial.folder,expected);
    const persistence=tools.compare(target,'2.7.60')>=0 && require('./tagging-persistence.cjs');
    const tagged=join(root,'project-with-tags');
    const saved=persistence && await persistence.seed(join(trial.folder,'editorlm.editorlm'),tagged);
    // Leave the candidate unconfirmed to exercise the real fallback on restart.
    const recovered=await tools.components({...options(),userData:rollback});
    assert.equal(recovered.folder,prior.folder);
    assert.equal(recovered.rejected,candidateDigest);
    if (saved) await persistence.registerOnFallback(join(recovered.folder,'editorlm.editorlm'),tagged,saved);
    const direct=await tools.components({...options(),userData:join(root,'direct')});
    assert.equal(direct.version,target);
    verifyInstalled(direct.folder,expected);
    await direct.confirm();
    if (saved) await persistence.editAgain(join(direct.folder,'editorlm.editorlm'),tagged,saved);
    platform='macos';
    const portable=await tools.components({...options(),userData:join(root,'portable')});
    assert.equal(portable.version,target);
    verifyInstalled(portable.folder,expected);
    await portable.confirm();
    assert.equal(json(join(builtin,'editorlm','package.json')).version,base);
    console.log(JSON.stringify({base,previous:old.version,target,digest:candidateDigest,files:next.files.length,siblings,
      reviewedFiles:receipt?.sha256,windowsWorkbench:!!workbench,fixtureKeys:true,simulatedGrants:true,activeDownloads:1,reopenDownloads:0,
      tagRecovery:!!saved,preservesSource:true,corruptionRejected:true,rollbackToConfirmed:true,macEnvelopePortableOnly:true,nativeMac:false}));
  } finally {
    global.fetch=originalFetch;
  }
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
