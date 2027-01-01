'use strict';

// Windows QA only. Replays a sanitized response from the in-process service
// against the original desktop modules, never a browser, account or network.
// The installer input is read only and the separate marked copy is never run.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {compileFunction} = require('node:vm');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {execFileSync} = require('node:child_process');
const {validatePair, release} = require('./unattended-desktop.cjs');
const {forwardVersion} = require('./forward-version.cjs');

const root = path.resolve(__dirname, '../..');
const platform = 'windows';
const stageOrigin = 'https://desktop-delivery.invalid';
const storageOrigin = 'https://editorlmpilotfilesilc.blob.core.windows.net';
const digest = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, {cwd:root, windowsHide:true,
  stdio:['ignore','pipe','pipe'], encoding:'utf8', maxBuffer:4*1024*1024});
const fileName = v => 'EditorLM-Setup-' + v + '.exe';

class Invalid extends Error {}
function check(value, tag) { if (!value) throw new Invalid(tag); }
function exactPath(dir) {
  return path.isAbsolute(dir) && fs.realpathSync.native(dir) === path.resolve(dir) &&
    fs.lstatSync(dir).isDirectory() && !/dropbox/i.test(dir);
}
function reportIdentity(report) {
  check(report === process.env.EDITORLM_TEST_REPORT && exactPath(report), 'report-path');
  const id = path.relative(path.join(root,'test-reports'),report).split(path.sep).join('/');
  check(/^\d{4}-\d\d-\d\d\/\d{6}-[A-Za-z0-9-]+-[A-Za-z0-9]{6}$/.test(id), 'report-id');
  return id;
}
async function hashFile(file) {
  const h = createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) h.update(bytes);
  return h.digest('hex');
}

function validateProjection(row, runId, base, target) {
  const file = fileName(target.version);
  const offer = {version:target.version, file, bytes:target.bytes, sha256:target.sha256,
    path:'/download?platform=windows', signatureStatus:'unsigned'};
  const storagePath = '/desktop-installers/' + target.version + '/windows/' + file;
  check(isDeepStrictEqual(row,{runId, base, target:target.version, offer, storagePath,
    readOnly:true, httpsOnly:true, redirectStatus:303}), 'inconsistent-projection');
  return {offer,storagePath};
}

// Keep release documentation explicit. The Windows guest has its own,
// narrower change policy in unattended-desktop.cjs.
const controllerDocuments = new Set([
  'Docs/Implementation_Plans/Desktop_Package_Upgrade_Checks_HE.md',
  'Docs/Implementation_Plans/Dependency_Update_Agent_Runbook_HE.md',
  'Docs/Implementation_Plans/System_Update_Management_Plan_HE.md',
  'Docs/Project_Book/11_Current_State_Verification.md',
]);
function allowedControllerChange(name) {
  return controllerDocuments.has(name) ||
    /^(?:desktop\/test\/|scripts\/(?:Test-Desktop(?:Unattended|QaSequence)\.ps1$|test-(?:desktop-|accounts-auth)))/.test(name);
}

function pair(previous) {
  const dir = path.resolve(process.env.LOCALAPPDATA,'EditorLM','Development','Candidates');
  check(exactPath(dir), 'candidate-directory');
  const manifest = JSON.parse(git('show','HEAD:package.json'));
  const lock = JSON.parse(git('show','HEAD:package-lock.json'));
  const current = manifest.version;
  const forward = forwardVersion(manifest,lock);
  check(previous === undefined || /^\d+\.\d+\.\d{1,4}$/.test(previous), 'invalid-base');
  const before = release(dir,previous ?? current,true);
  const after = release(dir,previous === undefined ? forward : current,true);
  validatePair(before,after,previous);
  const revision = git('rev-parse','HEAD').trim();
  check(!git('status','--porcelain') && git('merge-base',after.source,revision).trim()===after.source,
    'unverified-revision');
  // Read products directly from the build commits. A separate QA checkout may
  // include extra test files but must never substitute local product changes.
  const changed = git('diff','--no-renames','--name-only','-z',after.source,revision,'--');
  check(changed.split('\0').filter(Boolean).every(allowedControllerChange), 'changed-product');
  const folder = path.join(dir,after.version+'-'+after.source.slice(0,8),'windows');
  const installer = path.join(folder,fileName(after.version));
  check(exactPath(folder) && fs.lstatSync(installer).isFile(), 'installer-type');
  return {before,after,revision,installer};
}

// Evaluate exact Git blobs with one transport injection scoped to these three
// modules. Neither the caller's fetch nor the installed application is changed.
function product(commit, transport) {
  const hashes = {};
  function fromGit(name, dependencies={}) {
    const text = git('cat-file','blob',commit+':desktop/access/'+name);
    hashes[name] = digest(text);
    const mod = {exports:{}};
    const local = id => {
      if (Object.hasOwn(dependencies,id)) return dependencies[id];
      check(['node:crypto','node:fs/promises','node:path','node:util','node:zlib','node:fs',
        'node:timers/promises'].includes(id), 'unexpected-import');
      return require(id);
    };
    compileFunction(text,['require','module','fetch'],{filename:name})(local,mod,transport);
    return mod.exports;
  }
  const updates = fromGit('updates.cjs');
  const {updateStatus} = fromGit('update-status.cjs',{'./updates.cjs':updates});
  const {leaseExpiry} = fromGit('lease.cjs');
  return {updates,updateStatus,leaseExpiry,hashes};
}

async function replay({before,after,installer,destination,projection,runId,requestGrant}) {
  const {offer,storagePath} = validateProjection(projection,runId,before.version,after);
  const cut = Math.min(1048576+137, Math.floor(offer.bytes/3));
  check(cut>0 && !fs.existsSync(destination), 'destination-exists');
  const offsets=[], progress=[];
  let grants = 0, link;
  async function transport(url,options) {
    const offset = offsets.length===0 ? 0 : cut;
    if (url===stageOrigin+offer.path) {
      check(grants===offsets.length && grants<2 && options.redirect==='manual' &&
        options.headers.Authorization==='Bearer offline-test', 'grant-request');
      const row = requestGrant ? await requestGrant(grants+1) : projection;
      validateProjection(row,runId,before.version,after);
      // No production credential, signed link, or request to the storage host.
      link=storageOrigin+storagePath+'?sp=r&sr=b&spr=https&offlineAttempt='+(++grants);
      return new Response(null,{status:row.redirectStatus,headers:{location:link}});
    }
    const headers = new Headers(options.headers);
    check(url instanceof URL && url.href===link && options.redirect==='error' &&
      !headers.has('authorization') && !headers.has('cookie') &&
      headers.get('range')===(offset ? 'bytes='+offset+'-' : null), 'storage-request');
    link=undefined;
    offsets.push(offset);
    // Advertise the full length, then simulate a premature transport EOF.
    const body = fs.createReadStream(installer,{start:offset, end:offset ? offer.bytes-1 : cut-1});
    return {status:offset ? 206 : 200,body,headers:new Headers({
      'content-length':String(offer.bytes-offset),
      ...(offset?{'content-range':'bytes '+offset+'-'+(offer.bytes-1)+'/'+offer.bytes}:{})
    })};
  }
  const client = product(before.source, transport);
  const current = product(after.source, transport);
  const status = client.updateStatus({base:before.version, release:offer, platform});
  check(status.availableVersion===after.version && !status.installerReady &&
    !current.updateStatus({base:after.version,release:offer,platform}).availableVersion, 'update-selection');
  const input = {origin:stageOrigin, access:'offline-test', route:offer.path, blobPath:storagePath.slice('/desktop-installers/'.length),
    bytes:offer.bytes,sha256:offer.sha256,signal:new AbortController().signal,
    report:e=>{if(e.phase!=='downloading' || e.bytes===offer.bytes) progress.push([e.phase,e.bytes]);}};
  await client.updates.prepareInstaller(destination,input);
  check(grants===2 && isDeepStrictEqual(offsets,[0,cut]) &&
    isDeepStrictEqual(progress,[['connecting',0],['retrying',cut],['connecting',cut],
      ['downloading',offer.bytes],['verifying',offer.bytes],['verified',offer.bytes]]), 'range-resume');
  const file=fs.lstatSync(destination);
  check(file.isFile() && file.size===offer.bytes && await hashFile(destination)===offer.sha256, 'output-digest');
  check(process.platform!=='win32' || /^ZoneId=3\s*$/mi.test(fs.readFileSync(destination+':Zone.Identifier','utf8')), 'origin-marker');
  progress.length=0;
  await client.updates.prepareInstaller(destination,input);
  check(grants===2 && isDeepStrictEqual(progress,[['verifying',offer.bytes],['verified',offer.bytes]]),
    'unexpected-second-transfer');
  check(client.updateStatus({base:before.version,release:offer,platform,installerReady:true}).installerReady===true,
    'installer-not-ready');
  return {modules:{before:client.hashes,after:current.hashes},grantsRequested:grants,grantResponsesFromService:requestGrant ? 2 : 0,
    rangeStart:cut,transferred:offer.bytes,downloadSha256:offer.sha256,originMarked:process.platform==='win32'};
}

async function verifyDelivery({report,previous,projection,requestGrant}) {
  const runId=reportIdentity(report);
  const out=path.join(report,'offline-delivery.json');
  const record={schema:'editorlm.qa.desktop.delivery.v1',runId,localOnly:true,releaseEligible:false,liveUpdate:false,
    liveRegistration:false,installerExecuted:false,windowsPrompt:false,approvalCreated:false,productionStorageContacted:false,
    transport:'local-file-replay',result:'failed',checks:{}};
  try {
    check(process.platform==='win32', 'windows-required');
    const scratch=os.tmpdir();
    check(exactPath(scratch) && /^elm-[A-Za-z0-9]{6}$/.test(path.basename(scratch)), 'scratch-path');
    const items=pair(previous);
    const {before,after,revision}=items;
    Object.assign(record,{revision,baseRevision:before.source,productRevision:after.source,base:before.version,
      target:after.version,installerBytes:after.bytes,installerSha256:after.sha256,vsixSha256:after.vsixSha256,
      source:requestGrant?'isolated-service-each-grant':'registration-response-replay',
      baseReceipt:before.buildReceipt,targetReceipt:after.buildReceipt});
    record.checks.receipts=true;
    validateProjection(projection,runId,before.version,after);
    record.checks.offer=true;
    const dir=fs.mkdtempSync(path.join(scratch,'offline-delivery-'));
    try {
      const destination=path.join(dir,fileName(after.version));
      record.transfer=await replay({...items,destination,projection,runId,requestGrant});
      Object.assign(record.checks,{versionSelection:true,fullDownload:true,rangeResume:true,digest:true,
        noSecondTransfer:true,originMarked:true});
    } finally {
      check(exactPath(dir) && path.dirname(dir)===scratch, 'cleanup-path');
      fs.rmSync(dir,{recursive:true,maxRetries:10,retryDelay:300});
      check(!fs.existsSync(dir),'cleanup-failed');
      record.checks.cleanup=true;
    }
    check(isDeepStrictEqual(pair(previous),items),'input-changed');
    record.checks.rechecked=true;
    record.result='passed-local';
  } catch(e) {
    record.reason=e instanceof Invalid?e.message:'delivery-failed';
    throw new Error(record.reason);
  } finally {
    fs.writeFileSync(out,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  return record;
}

module.exports={verifyDelivery,validateProjection,replay,product,pair,allowedControllerChange};
