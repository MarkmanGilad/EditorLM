'use strict';
// Run with scripts/test-report.cjs. This exercises the installed updater on a
// disposable profile, without changing the bundle, a login or any opened project.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {pathToFileURL} = require('node:url');

const sha = value => createHash('sha256').update(value).digest('hex');
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const {join} = path;
const hex = /^[0-9a-f]{64}$/;
const native = process.platform === 'darwin';
const [application, archiveFile, envelopeFile, base, target, digest, mode, host, controls] = process.argv.slice(2);
const portable = !native && process.platform === 'win32' && mode === '--archive-only';
const platform = 'macos';

// A valid envelope is insufficient if opening a document has changed the
// notarized installation. Observe the tree without following any links.
// Keep the first differences by stage, even if a later operation undoes one.
function watchBundle(folder) {
  function scan() {
    const items=new Map();
    function visit(dir) {
      for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
        const full=join(dir,entry.name);
        if (entry.isDirectory()) { visit(full); continue; }
        const stat=fs.lstatSync(full,{bigint:true});
        const link=stat.isSymbolicLink()?fs.readlinkSync(full):'';
        items.set(path.relative(folder,full),[stat.mode,stat.size,stat.mtimeNs,stat.ino,link].join(':'));
      }
    }
    visit(folder);
    return items;
  }
  let previous=scan(),count=0;
  console.log('MAC_APP_INVENTORY',previous.size);
  return phase=>{
    const current=scan();
    const added=[],missing=[],changed=[];
    for (const [name,props] of current) {
      if (!previous.has(name)) added.push(name);
      else if (previous.get(name)!==props) changed.push(name);
    }
    for (const name of previous.keys()) if (!current.has(name)) missing.push(name);
    const rows=added.length+missing.length+changed.length;
    if (rows) {
      count+=rows;
      console.error('MAC_APP_DIFFERENCE',phase,JSON.stringify({
        added:added.length,missing:missing.length,changed:changed.length,
        examples:[...added.slice(0,6),...missing.slice(0,6),...changed.slice(0,6)]}));
    } else console.log('MAC_APP_UNCHANGED',phase);
    previous=current;
    return count;
  };
}

function validateMac() {
  const run = (file, args) => {
    const r = spawnSync(file, args, {encoding:'utf8', timeout:120000});
    if (r.status!==0) {
      const details=String(r.stderr).split(/\r?\n/).filter(line=>/invalid|missing|added|modified|sealed|rejected/i.test(line));
      console.error('MAC_SIGNATURE_FAILURE',JSON.stringify(details.slice(0,12)));
    }
    assert.equal(r.status, 0, path.basename(file) + ' validation failed: ' + String(r.stderr).slice(-360));
    return r.stdout + r.stderr;
  };
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=3', application]);
  const info = run('/usr/bin/codesign', ['-d', '--verbose=4', application]);
  const hash = info.match(/^CDHash=([a-f0-9]+)$/mi)?.[1];
  assert(hash && /^TeamIdentifier=3N5S2U6L22$/m.test(info), 'Unexpected publisher or missing CDHash');
  const gate = run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', application]);
  assert.match(gate, /Notarized Developer ID/);
  console.log('Apple signature, Gatekeeper and CDHash', hash);
  return hash;
}

function verifyReleaseContents(bundle,tools,base,target) {
  assert.equal(bundle.format, 1);
  assert.equal(bundle.agents, undefined, 'Unexpected agent change');
  assert(Array.isArray(bundle.files) && bundle.files.length > 0 && bundle.files.length <= 25000);
  const tagging = tools.compare(target,'2.7.60') >= 0;
  const expected = new Set(['editorlm.editorlm']);
  const office = 'editorlm.office-open-xml-viewer';
  if (tagging && tools.compare(base,'2.7.60') < 0) expected.add(office);
  else if (tagging) {
    // A base with tagging already has Office. Only the reviewed 0.92.4
    // replacement is optional here. Hash the 15 unmodified extension/ files
    // from the VSIX pinned in package_pilot.py, independent of ZIP metadata.
    const entries = bundle.files.filter(f=>f?.path?.startsWith(office+'/'));
    if (entries.length) {
      const hashes = entries.map(({path,data,executable})=>{
        assert(typeof data === 'string' && (executable === undefined || executable === false), 'Unexpected Office file');
        return [path.slice(office.length+1),sha(Buffer.from(data,'base64'))];
      }).sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0);
      assert.equal(sha(JSON.stringify(hashes)),'92224e4b01f06af6b652e4c098efa8da1246f20f194c4a2752c2d94571e608d6',
        'Expected the reviewed Office 0.92.4 files');
      expected.add(office);
    }
  }
  const seen = new Set();
  for (const file of bundle.files) {
    assert(tools.validComponentPath(file?.path) && !file.path.toLowerCase().includes('/school-mcp/'), 'Unexpected path');
    const id = file.path.split('/')[0];
    assert(expected.has(id), 'Unexpected component '+id);
    seen.add(id);
  }
  for (const id of expected) assert(seen.has(id), 'Missing component '+id);
  const core = bundle.files.find(row=>row.path==='editorlm.editorlm/package.json');
  assert(core && JSON.parse(Buffer.from(core.data,'base64')).version === target, 'Unexpected core version');
  // Verify the complete archive by itself, including the tag commands, Word
  // port and rendering worker. No parent may supply a missing file at test time.
  if (tagging) require('../component_continuity.cjs').completeSnapshot({
    version:target,minBase:base,platform:'macos',previous:null
  },bundle.files);
  return expected;
}

async function main() {
  assert(native ? (mode === undefined || (mode === '--workbench' && host)) : portable, 'Expected native macOS or explicit portable archive test');
  assert(hex.test(digest) && process.env.EDITORLM_TEST_REPORT, 'Expected pinned SHA-256 and test report');
  const tmp = fs.realpathSync(os.tmpdir());
  assert(/^elm-[A-Za-z0-9]+$/.test(path.basename(tmp)) && !/dropbox/i.test(tmp), 'Use the isolated report runner');
  if (native) assert.equal(process.arch, 'arm64');
  const before = native ? validateMac() : null;
  const inspect=native?watchBundle(application):()=>0;
  const app = native ? join(application, 'Contents', 'Resources', 'app') : application;
  const builtin = join(app, 'extensions'), access = join(app, 'out', 'editorlm-access');
  const tools = require(join(access, 'updates.cjs'));
  const {refreshBuiltinCache} = require(join(access, 'builtin-cache.cjs'));
  const keys = json(join(access, 'component-trust.json')).keys;
  assert.equal(json(join(access, 'product-version.json')).version, base);
  assert.equal(json(join(builtin, 'editorlm', 'package.json')).version, base);
  const envelope = json(envelopeFile);
  const manifest = tools.validateEnvelope(envelope, keys, platform);
  const bytes = fs.readFileSync(archiveFile);
  assert.equal(manifest.minBase, base);
  assert.equal(manifest.version, target);
  assert(tools.compare(target, base) > 0);
  assert.equal(manifest.bytes, bytes.length);
  assert.equal(manifest.sha256, digest);
  assert.equal(sha(bytes), digest);
  assert.throws(() => tools.validateEnvelope(envelope, keys, 'windows'));
  const bad = {...envelope, signature:(envelope.signature[0] === 'a' ? 'b' : 'a') + envelope.signature.slice(1)};
  assert.throws(() => tools.validateEnvelope(bad, keys, platform));
  const bundle = JSON.parse(gunzipSync(bytes,{maxOutputLength:384*1024*1024}));
  const overrides = verifyReleaseContents(bundle,tools,base,target);
  const runtime = join(app, 'editorlm-runtime');
  process.env.EDITORLM_DESKTOP_RUNTIME = runtime;
  const reader = native ? join(runtime, 'python', 'bin', 'python3') : join(runtime,'python','python.exe');
  const origin = 'https://test-account.editorlm.com';
  const url = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' + target
    + '/macos/EditorLM-Components-' + target + '.json.gz?sp=r&sr=b&spr=https';
  const root = fs.mkdtempSync(join(tmp,'mac-check-'));
  const userData = join(root, 'profile'), project = join(root, 'project');
  const options = {base, userData, builtin, origin, access:'test-fixture', envelope, keys, platform};
  const originalFetch = global.fetch;
  let grants = 0, copies = 0, badBody = false, offline = false;
  global.fetch = async (input, opts) => {
    if (offline) throw new Error('Simulated offline session');
    if (String(input) === origin + '/download/components?platform=macos') {
      assert.equal(opts.redirect, 'manual');
      assert.equal(opts.headers.Authorization, 'Bearer test-fixture');
      grants++;
      return new Response(null, {status:303, headers:{location:url}});
    }
    if (String(input) !== url) throw Error('Unexpected network call');
    copies++;
    const data = Buffer.from(bytes);
    if (badBody) data[120] ^= 1;
    return new Response(data, {headers:{'Content-Length':String(data.length)}});
  };
  try {
    const unsupported = await tools.components({...options, base:'0.0.1'});
    assert(unsupported.needsBase && !unsupported.folder);
    assert(!(await tools.components({...options,envelope:bad})).folder);
    assert.equal(grants, 0);
    badBody = true;
    assert(!(await tools.components({...options,userData:join(root,'damaged')})).folder);
    badBody = false;
    assert.equal(copies, 1);
    fs.mkdirSync(project);
    const note = join(project, 'example.md');
    const noteBytes = Buffer.from('# Example\n\nTrial text from a synthetic project.\n');
    fs.writeFileSync(note, noteBytes);
    const workbench = host && require('./component-workbench.cjs').createWorkbench(
      fs.realpathSync(host), root, userData, {pdfReader:reader});
    const open = fs.openSync(note, 'r');
    let state;
    try {
      const prepare = async () => {
        await tools.prepareComponent({...options,manifest});
        assert(!(await tools.components({...options,readOnly:true})).folder, 'Staging switched an active profile');
      };
      if (workbench) await workbench('before',builtin,base,prepare);
      else await prepare();
      inspect('base-editor');
      state = await tools.components(options);
      assert.equal(state.version,target);
      assert.equal(copies,2);
      assert.equal(grants,2);
      assert.deepEqual(fs.readFileSync(open),noteBytes);
    } finally { fs.closeSync(open); }
    const snapshot = state.folder, ext = join(snapshot,'editorlm.editorlm');
    assert.equal(fs.realpathSync(snapshot), join(tools.componentRoot(userData,base),digest));
    for (const f of bundle.files) {
      const file = join(snapshot,f.path);
      assert(fs.lstatSync(file).isFile() && fs.readFileSync(file).equals(Buffer.from(f.data,'base64')), f.path);
    }
    let other = 0;
    const replaced = new Set();
    for (const entry of fs.readdirSync(builtin,{withFileTypes:true})) {
      if (!entry.isDirectory()) continue;
      const folder=join(builtin,entry.name), file=join(folder,'package.json');
      const pkg=fs.existsSync(file) ? json(file) : {};
      const id=pkg.publisher+'.'+pkg.name;
      if (overrides.has(id)) {
        assert(!replaced.has(id), 'Duplicate base extension '+id);
        const active=join(snapshot,id);
        assert(fs.lstatSync(active).isDirectory() && fs.realpathSync(active)===active, 'Linked replacement '+id);
        const manifest=json(join(active,'package.json'));
        assert.equal(manifest.publisher+'.'+manifest.name,id);
        assert(tools.compare(manifest.version,pkg.version)>0,'Expected a newer version for '+id);
        replaced.add(id);
        continue;
      }
      assert.equal(fs.realpathSync(join(snapshot,entry.name)), fs.realpathSync(folder));
      other++;
    }
    assert.deepEqual(replaced,overrides);
    assert(other > 0);
    assert.equal(json(join(ext,'package.json')).version,target);
    const cacheDir=join(userData,'CachedProfilesData','__default__profile__');
    fs.mkdirSync(cacheDir,{recursive:true});
    const cache=join(cacheDir,'extensions.builtin.cache');
    if (!workbench) fs.writeFileSync(cache,JSON.stringify({input:{type:0},result:[{identifier:{id:'editorlm.editorlm'},manifest:{version:base}}]}));
    await refreshBuiltinCache(userData,ext);
    if (!workbench) assert(!fs.existsSync(cache));
    const configs=['desktop-service.json','desktop-ocr.json'];
    for (const file of configs) {
      assert.deepEqual(json(join(ext,file)),json(join(builtin,'editorlm',file)),file);
    }
    assert.equal(json(join(ext,'desktop-service.json')).accountDeployment.origin,origin);
    inspect('component-preparation');
    const run = spawnSync(reader,['-IB','-X','utf8',join(__dirname,'document-runtime.py'),runtime,ext],
        {encoding:'utf8',timeout:200000});
    assert.equal(run.status,0,'Installed Hebrew PDF test failed: '+String(run.stderr).slice(-1000));
    inspect('installed-office-and-pdf');
    console.log('PDF_COMPONENT_OK: office round trip, Hebrew text, table headings, amounts and page render');
    if (controls) {
      const group = join(__dirname, '..', '..', 'test', 'pdf_control_group.py');
      const installed = join(ext, 'resources', 'project-shell', 'tools');
      const result = spawnSync(reader, ['-IB','-X','utf8',group,controls,'--tools',installed],
          {encoding:'utf8',timeout:420000});
      assert.equal(result.status,0,'Reference group failed: '+String(result.stderr).slice(-1200));
      console.log(result.stdout.trim());
      inspect('reference-group');
      await require('./installed-pdf-queue.cjs').verifyInstalledPdfQueue({root,ext,reader,runtime,controls,inspect});
    }
    const moduleAt = name => import(pathToFileURL(join(ext,'out','src',name)).href);
    const school = await moduleAt('integrations/schoolMcp.js');
    const fixture={userId:'ordinary',accessToken:'synthetic',expiresAt:Date.now()+300000};
    const grant = user => async () => Response.json({kind:'editorlm.school-access.v1',version:'0.8.2',allowed:true,subject:user});
    assert.equal(await school.checkSchoolAccess(fixture,async()=>new Response(null,{status:403})),false);
    assert.equal(await school.checkSchoolAccess(fixture,grant('other')),false);
    assert.equal(await school.checkSchoolAccess(fixture,grant('ordinary')),true);
    assert.equal(await school.checkSchoolAccess(fixture,async()=>{throw Error('offline');}),false);
    fs.mkdirSync(join(project,'sources'));
    await (await moduleAt('core/projectSettings.js')).writeProjectSettings(project,
      {conversation:'English',artifact:'English',layoutVersion:2});
    fs.writeFileSync(join(project,'sources','sample.txt'),'Synthetic acceptance test for local registration.');
    const processed=await (await moduleAt('sources/basicProcessing.js')).processExistingBasicTextSources(project);
    assert.equal(processed.length,1);
    assert.equal(processed[0].outcome,'processed');
    inspect('project-registration');
    if (workbench) await workbench('after',snapshot,target);
    inspect('updated-editor');
    await state.confirm();
    const confirmed = await tools.components(options);
    assert.equal(confirmed.folder,snapshot);
    if (workbench) {
      await refreshBuiltinCache(userData,ext);
      await workbench('reopened',confirmed.folder,target);
      inspect('reopened-editor');
    }
    assert.equal(copies,2);
    assert.equal(grants,2);
    offline=true;
    assert.equal((await tools.components({...options,envelope:undefined})).folder,snapshot);
    assert.deepEqual(fs.readFileSync(note),noteBytes);
    offline=false;
    const rollback = {...options,userData:join(root,'rollback')};
    const trial=await tools.components(rollback);
    assert.equal(trial.version,target);
    const persistence=tools.compare(target,'2.7.60')>=0 && require('./tagging-persistence.cjs');
    const tagged=join(root,'project-with-tags');
    const saved=persistence && await persistence.seed(join(trial.folder,'editorlm.editorlm'),tagged);
    const rejected=await tools.components(rollback);
    assert.equal(rejected.rejected,digest);
    assert(!rejected.folder);
    if (saved) await persistence.editAgain(ext,tagged,saved);
    console.log(JSON.stringify({platform:process.platform,arch:process.arch,version:target,base,sha256:digest,
      bytes:bytes.length,files:bundle.files.length,otherBuiltins:other,activeDownloads:1,secondLaunchDownloads:0,
      checkedExtensions:[...replaced],
      hebrewPdf:true,tableValues:2,workbench:!!workbench,
      tagRecovery:!!saved,registration:true,restoredAfterFailure:true,simulatedGrants:true,realSchoolConnection:false}));
  } finally {
    global.fetch = originalFetch;
    const changes=inspect('rollback-or-exit');
    if (native) assert.equal(validateMac(),before,'Application signature changed');
    assert.equal(changes,0,'Test activity changed files inside EditorLM.app');
    assert.equal(json(join(access,'product-version.json')).version,base);
  }
  console.log(native ? 'MAC_UPDATER_OK' : 'PORTABLE_ONLY: native verification remains required');
}
module.exports = {verifyReleaseContents};
if (require.main === module) main().catch(e=>{console.error(e.stack || e);process.exitCode=1;});
