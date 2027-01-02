'use strict';
// Separate, non-release experiment only. Never import this code from an
// installed component. The original 2.8.0 files and trust store stay intact.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {join}=path;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const real=fs.realpathSync.native;
const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const check=(ok,labError)=>{if(!ok)throw Object.assign(new Error(labError),{labError});};
// Fixed to the independently reviewed development VSIX. Never a channel offer.
const candidate=Object.freeze({
  version:'2.8.2',
  source:'897e504760782e8a91b2c52dd9dbc8c5748f58d5',
  vsixSha256:'3cf7b9230285d21acfe6819447e2295da941826746b8433f9584553f5a40f3c7',
  bytes:23099465,
  count:856,
  extensionJs:'afb8364eaef5f33b4229ceac81c40bcbbd6f72b0a1b1192bd07294b4324e387b',
  tree:'1ede1005b1c7cbe6807a419dcb2adc93f5af2330d537a4171aee22989a91b14e'
});
function identity(mode) {
  check((mode==='active'||mode==='retry'||mode==='expiry') && candidate && candidate.version==='2.8.2' &&
    Number.isSafeInteger(candidate.count) && candidate.count>0 && candidate.count<3000 &&
    Number.isSafeInteger(candidate.bytes) && candidate.bytes>0 && candidate.bytes<64000000 &&
    /^[a-f0-9]{40}$/.test(candidate.source) &&
    [candidate.vsixSha256,candidate.tree,candidate.extensionJs].every(d=>/^[a-f0-9]{64}$/.test(d)),'unknown-core-fixture');
  return {mode,...candidate};
}
function observedTree(dir,spec) {
  const entries=[];
  const collect=(folder,prefix='')=>{
    check(fs.lstatSync(folder).isDirectory() && !path.relative(real(folder),folder),'test-core-folder');
    for (const leaf of fs.readdirSync(folder)) {
      const file=join(folder,leaf),info=fs.lstatSync(file);
      if(info.isDirectory()) {collect(file,prefix+leaf+'/');continue;}
      check(info.isFile() && !path.relative(real(file),file) && info.size<=64*1024*1024,'test-core-file');
      // Only the fixture's own separate descriptor is outside the reviewed VSIX.
      if (!prefix && leaf==='desktop-service.json') continue;
      check(entries.length<spec.count,'test-core-extra-file');
      entries.push([prefix+leaf,hash(fs.readFileSync(file))]);
    }
  };
  collect(dir);
  entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
  const manifest=json(join(dir,'package.json'));
  const tree=hash(JSON.stringify(entries));
  const extensionJs=entries.find(([name])=>name==='out/src/extension.js')?.[1];
  check(entries.length===spec.count && tree===spec.tree && extensionJs===spec.extensionJs &&
    manifest.publisher==='editorlm' && manifest.name==='editorlm' && manifest.version===spec.version &&
    manifest.main.replace(/^\.\//,'')==='out/src/extension.js','test-core-identity');
  return {count:entries.length,tree,extensionJs,version:manifest.version};
}
// The loader accepts a well-formed lab envelope with the in-memory test key,
// then must reject that same envelope using its own unmodified public keys.
// There is no key installation, download, call to confirm() or state mutation.
function testEnvelope(tools,installedKeys,bytes) {
  check(Array.isArray(installedKeys) && installedKeys.length>0 &&
    installedKeys.every(k=>k?.id && crypto.createPublicKey(k.publicKey).asymmetricKeyType==='ed25519'),'missing-installed-trust');
  const manifest={kind:'editorlm.desktop-components.v1',platform:'windows',version:'2.8.2',
    minBase:'2.8.0',bytes:bytes.length,sha256:hash(bytes)};
  const payload=Buffer.from(JSON.stringify(manifest));
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const fixtureKeys=[{id:'isolated-fixture',publicKey:publicKey.export({format:'pem',type:'spki'})}];
  const envelope={keyId:'isolated-fixture',payload:payload.toString('base64url'),
    signature:crypto.sign(null,payload,privateKey).toString('base64url')};
  check(same(tools.validateEnvelope(envelope,fixtureKeys,'windows'),manifest),'fixture-manifest');
  // Also exercise verification with a matching key id to exclude mere id mismatch.
  for(const keyId of [envelope.keyId,...installedKeys.map(k=>k.id)]) {
    let denied=false;
    try { tools.validateEnvelope({...envelope,keyId},installedKeys,'windows'); }
    catch(error){denied=error.message==='Invalid component signature';}
    check(denied,'fixture-trusted-by-base');
  }
  return {manifest,keys:fixtureKeys,envelope};
}

// The VSIX is independent input. Generate a test-only archive, excluding the
// two envelope files. Read no installation configuration or service data.
const archiveScript=String.raw`import base64,gzip,hashlib,json,sys,zipfile
source,dest,pin,count=sys.argv[1:]
def require(ok):
    if not ok: raise ValueError('reviewed package required')
with open(source,'rb') as raw:
    require(hashlib.sha256(raw.read()).hexdigest()==pin)
    raw.seek(0)
    with zipfile.ZipFile(raw) as z:
        rows=[]
        total=0
        meta=set()
        require(len(z.infolist())==int(count)+2)
        for part in z.infolist():
            name=part.filename
            require(not part.is_dir() and not part.flag_bits&1 and part.file_size<64*1024*1024)
            total+=part.file_size
            require(total<192*1024*1024)
            if name in ('extension.vsixmanifest','[Content_Types].xml'):
                meta.add(name)
                z.read(part)
                continue
            require(name.startswith('extension/') and not name.endswith('/'))
            path=name[len('extension/'):]
            require(path.lower() not in ('desktop-ocr.json','desktop-service.json') and name==part.orig_filename)
            rows.append(dict(path='editorlm.editorlm/'+path,data=base64.b64encode(z.read(part)).decode('ascii')))
        require(len(rows)==int(count) and len(meta)==2)
with open(dest,'xb') as handle:
    handle.write(gzip.compress(json.dumps(dict(format=1,files=rows),separators=(',',':')).encode('ascii'),compresslevel=4,mtime=0))
`;
async function stageTestCore({app,original,root,file,mode,env}) {
  const spec=identity(mode);
  const win='C:\\Users\\Tester\\AppData\\Local';
  const scope=()=>process.platform==='win32' && process.env.USERNAME==='Tester' &&
    !path.relative(real(os.tmpdir()),root) && !path.relative(join(win,'Temp'),path.dirname(root)) &&
    /^elm-[a-zA-Z0-9]{6}$/.test(path.basename(root)) &&
    !path.relative(join(win,'Programs/EditorLM Desktop/resources/app'),original) &&
    !path.relative(join(root,'copy-after/resources/app'),app) && !path.relative(real(app),app) &&
    !path.relative(real(original),original) && !Object.values(os.networkInterfaces()).flat().some(r=>!r.internal);
  check(scope() && !path.relative(real(file),file) && fs.lstatSync(file).isFile() &&
    fs.statSync(file).size===spec.bytes && !fs.existsSync(file+':Zone.Identifier') &&
    path.basename(file)==='editorlm-2.8.2.vsix' && hash(fs.readFileSync(file))===spec.vsixSha256,'fixture-vsix');
  const access=join(original,'out/editorlm-access'),target=join(app,'extensions/editorlm');
  check(!fs.existsSync(target) && !path.relative(real(path.dirname(target)),path.dirname(target)) &&
    json(join(access,'product-version.json')).version==='2.8.0','fixture-base');
  const archive=join(root,'isolated-core-fixture.json.gz');
  const python=join(original,'editorlm-runtime/python/python.exe');
  check(!path.relative(real(python),python) && fs.lstatSync(python).isFile(),'fixture-bundled-python');
  const proc=require('node:child_process').spawnSync(python,['-I','-B','-c',archiveScript,file,archive,
    spec.vsixSha256,String(spec.count)],{env,cwd:root,windowsHide:true,timeout:90000,stdio:'pipe'});
  check(proc.status===0 && fs.lstatSync(archive).isFile() && fs.statSync(archive).size<=128*1024*1024 &&
    scope() && hash(fs.readFileSync(file))===spec.vsixSha256,'fixture-archive');
  const tools=require(join(access,'updates.cjs'));
  const trust=join(access,'component-trust.json');
  const trustDigest=hash(fs.readFileSync(trust));
  const staged=await stageWithLoader(tools,json(trust).keys,fs.readFileSync(archive),root,join(app,'extensions'));
  const {manifest,folder}=staged;
  const extracted=join(folder,'editorlm.editorlm');
  check(fs.lstatSync(extracted).isDirectory() && !path.relative(real(extracted),extracted) &&
    !fs.existsSync(join(extracted,'desktop-service.json')) &&
    scope() && hash(fs.readFileSync(trust))===trustDigest,'unexpected-fixture-layout');
  const tree=observedTree(extracted,spec);
  fs.mkdirSync(target);
  fs.cpSync(extracted,target,{recursive:true,errorOnExist:true,force:false});
  check(same(tree,observedTree(target,spec)),'fixture-copy-mismatch');
  return {testKeyAccepted:true,isolatedLoader:true,loaderPending:true,networkRequests:0,installedTrustDenied:true,installedTrustUnchanged:true,
    releaseEligible:false,base:'2.8.0',fixture:spec,snapshot:tree,archiveSha256:manifest.sha256};
}

async function stageWithLoader(tools,installedKeys,bytes,root,builtin) {
  const {manifest,keys,envelope}=testEnvelope(tools,installedKeys,bytes);
  const base=manifest.minBase, userData=join(root,'isolated-loader');
  fs.mkdirSync(userData);
  const options={base,userData,builtin,platform:manifest.platform,envelope};
  const store=tools.componentRoot(userData,base);
  const snapshot=join(store,manifest.sha256);
  const pointer=join(store,'active.json');
  const cache=join(store,manifest.sha256+'.gz');
  check(!path.relative(join(userData,'User/globalStorage/editorlm.editorlm/desktop-components',base),store) &&
    !fs.existsSync(store) && fs.lstatSync(builtin).isDirectory() && !path.relative(real(builtin),builtin),'fixture-store');
  let requests=0;
  const saved=global.fetch;
  global.fetch=async()=>{requests++;throw Error('unexpected isolated loader request');};
  try {
    const denied=await tools.components({...options,keys:installedKeys});
    check(!denied.folder && !denied.version && !fs.existsSync(pointer) && !fs.existsSync(snapshot) &&
      !path.relative(real(store),store) && fs.readdirSync(store).length===0,'fixture-authorized-by-base');
    fs.writeFileSync(cache,bytes,{flag:'wx'});
    const selected=await tools.components({...options,keys});
    check(selected.folder===snapshot && selected.version===manifest.version && !selected.rejected &&
      !selected.needsBase && !fs.existsSync(cache) && !path.relative(real(snapshot),snapshot) &&
      fs.lstatSync(snapshot).isDirectory() && requests===0,'fixture-loader');
    const state=json(pointer);
    check(state.pending===true && state.previous===null && state.current?.hash===manifest.sha256 &&
      state.current?.version===manifest.version,'fixture-pointer');
    const linked=fs.readdirSync(builtin).filter(n=>fs.lstatSync(join(builtin,n)).isDirectory());
    check(!linked.includes('editorlm') && !linked.includes('editorlm.editorlm') &&
      same(fs.readdirSync(snapshot).sort(),[...linked,'editorlm.editorlm'].sort()),'fixture-layout');
    for(const name of linked){
      const file=join(snapshot,name);
      check(fs.lstatSync(file).isSymbolicLink() && !path.relative(real(file),join(builtin,name)),'fixture-link');
    }
    return {manifest,folder:snapshot};
  } finally {global.fetch=saved;}
}

// This function runs only inside the EditorLM webview of the dedicated QA
// copy. The outer page also has to verify BOTH hits inside the sidebar.
function retryControl(doc,href,press) {
  const measuring=press==null;
  const reject=reason=>measuring ? null : {rejected:reason};
  const visible=e=>e?.isConnected && e.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    !e.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]');
  const host=doc.getElementById('active-frame'),body=host?.contentDocument;
  if (doc.location.href!==href || doc.visibilityState!=='visible' ||
      body?.visibilityState!=='visible' || !visible(host)) return reject('frame');
  const one=selector=>{
    const all=body.querySelectorAll(selector);
    return all.length===1?all[0]:null;
  };
  const box=one('header.panel-head > #account-retry[role="alert"]');
  const warning=one('#account-retry > p.warning');
  const button=one('button[data-command="refresh-account"]');
  if(!visible(box) || !visible(warning) || !visible(button) || !box.contains(warning) ||
     !box.contains(button) || button.disabled!==false || button.form || button.parentElement!==box ||
     !button.classList.contains('primary') || button.hasAttribute('formaction') ||
     warning.lastChild?.nodeType!==3 || !warning.lastChild.nodeValue.startsWith('EditorLM could not verify your account status.') ||
     button.textContent.trim()!=='Retry connection' ||
     body.querySelector('#usage-review,button[data-command="accept-usage-consent"],#local-tools-consent,#editorlm-token-consent') ||
     box.querySelectorAll('button').length!==1) return reject('control');
  const locate=node=>{
    const r=node.getBoundingClientRect(), frame=host.getBoundingClientRect();
    const x=r.left+r.width/2,y=r.top+r.height/2;
    if(r.width<=0 || r.height<=0 || r.left<0 || r.top<0 || r.right>body.defaultView.innerWidth ||
       r.bottom>body.defaultView.innerHeight || !node.contains(body.elementFromPoint(x,y))) return null;
    const point={x:frame.left+(host.clientLeft+x)*frame.width/host.offsetWidth,
      y:frame.top+(host.clientTop+y)*frame.height/host.offsetHeight};
    return Number.isFinite(point.x) && Number.isFinite(point.y) &&
      doc.elementFromPoint(point.x,point.y)===host?point:null;
  };
  const hit={warning:locate(warning),button:locate(button)};
  if (!hit.warning || !hit.button) return reject('coverage');
  if (measuring) return hit;
  // Electron can reorder object keys on the way back to main. Require the
  // exact field set and exact numeric points on this final frame inspection.
  const exact=(value,keys)=>value!==null && typeof value==='object' && !Array.isArray(value) &&
    Reflect.ownKeys(value).length===keys.length && keys.every(k=>{
      const field=Object.getOwnPropertyDescriptor(value,k);
      return field?.enumerable && Object.hasOwn(field,'value');
    });
  if (!exact(press,['allow','checkedAt','hit']) || press.allow!=='retry-once' ||
      !Number.isSafeInteger(press.checkedAt)) return reject('request');
  if (!exact(press.hit,['warning','button'])) return reject('schema');
  for (const name of ['warning','button']) {
    const point=press.hit[name];
    if (!exact(point,['x','y']) || !Number.isFinite(point.x) || !Number.isFinite(point.y))
      return reject('schema');
    if (!Object.is(point.x,hit[name].x) || !Object.is(point.y,hit[name].y)) return reject('moved');
  }
  const at=Date.now();
  if (at<press.checkedAt || at-press.checkedAt>=350) return reject('stale');
  button.click();
  return {at};
}

// The expiry comparison is passive. The third argument to retryControl is
// always null, including in a frame with a valid, enabled Retry. Do not
// transfer a point, a URL or DOM contents into the report.
async function expiryRetry(main,evaluate,readiness) {
  const valid=frame=>!frame.detached && !frame.isDestroyed?.();
  let seen=0;
  for(const frame of main.framesInSubtree) {
    if(!valid(frame) || !readiness.usageFrame(frame.url)) continue;
    const href=frame.url,hit=await evaluate(frame,retryControl,href,null);
    if(!hit) continue;
    if(!valid(frame) || frame.url!==href || ++seen!==1) return false;
    for(const point of [hit.warning,hit.button]){
      if(!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
      const outer=await evaluate(main,readiness.inspectLayer,href,point,'usage-review');
      if(!(outer?.width>0 && outer.height>0) || !valid(frame) || frame.url!==href) return false;
    }
  }
  return seen===1;
}

function initialPair(rows,readiness) {
  if (!Array.isArray(rows)) return false;
  const one=name=>{
    const hits=rows.filter(e=>e?.event===name);
    return hits.length===1?hits[0]:undefined;
  };
  const start=one('restore-watch-start'),tabs=one('retry-tabs-before'),geometry=one('retry-geometry');
  const earlier=(first,last)=>Number.isSafeInteger(first?.at) && Number.isSafeInteger(last?.at) &&
    first.at>0 && last.at>=first.at && rows.indexOf(first)<rows.indexOf(last);
  if(!earlier(start,tabs) || !earlier(tabs,geometry) || tabs.at-start.at<readiness.restoreWatchMs ||
    one('editor-usable')?.unobscured!==true || one('editor-usable')?.login!==true ||
    !['editor-usable','/workspace-ready','/ready','restored-preview-rendered','qa-core-active'].every(k=>earlier(one(k),start)) ||
    !['/workspace-ready','/ready'].every(k=>one(k).status===200) ||
    !readiness.visiblePair(start,geometry.panes) || !readiness.visiblePair(tabs,geometry.panes) ||
    !same(start.groups,tabs.groups) || geometry.warningVisible!==true || geometry.uncoveredButton!==true ||
    !tabs.exactClean || !tabs.noSaves || tabs.groups.some(g=>g.tabs.includes('welcome')) ||
    rows.some(e=>['error','sample-saved','restore-interrupted','retry-coverage-lost','explicit-open','source-open','preview-open',
      'retry-pressed','retry-authorized'].includes(e.event) || e.event.startsWith('probe-error-'))) return false;
  const last=rows.findLast(e=>e.event==='lab-surfaces'||e.event==='lab-surfaces-unavailable');
  return last?.event==='lab-surfaces' && last.visible===true && last.snapshots.filter(s=>
    s.home && s.uninitialized && s.unavailable==='sidebar' && s.retry==='sidebar' && !s.active && !s.terms).length===1 &&
    !rows.some(e=>e.event==='lab-context' && e.groups?.some(g=>g.selected==='welcome'));
}

// Triggered only by the real workbench's test probe. The extension host has
// already verified the saved bytes without asking the editor to open a file.
async function retryExperiment(win,readiness,note,readRows,has,marker,closing) {
  const {setTimeout:wait}=require('node:timers/promises');
  const wc=win.webContents;
  const exposed=()=>!closing() && !win.isDestroyed() && win.isVisible() &&
    !win.isMinimized() && !wc.isDestroyed() && /\/workbench\.html(?:[?#]|$)/.test(wc.getURL());
  const validFrame=frame=>!frame.detached && !frame.isDestroyed?.();
  const evaluate=(frame,fn,...args)=>frame.executeJavaScript('('+fn.toString()+')(document,'+
    args.map(x=>JSON.stringify(x)).join(',')+')');
  const until=async(flag,ms)=>{
    const end=Date.now()+ms;
    while(!has(flag) && !closing() && Date.now()<end) await wait(100);
    check(exposed() && has(flag),'retry-control-timeout');
  };
  const measure=async()=>{
    check(exposed(),'hidden-retry-window');
    const main=wc.mainFrame;
    const frames=main.framesInSubtree.filter(validFrame);
    const previews=[];
    for(const frame of frames) {
      if(!readiness.markdownFrame(frame.url)) continue;
      const href=frame.url,point=await evaluate(frame,readiness.previewPoint);
      if (point && validFrame(frame) && frame.url===href) previews.push({href,point});
    }
    check(previews.length===1,'no-visible-preview');
    const panes=await evaluate(main,readiness.paneGeometry,previews[0].href,previews[0].point);
    const targets=[];
    for(const frame of frames) {
      if(!readiness.usageFrame(frame.url)) continue;
      const href=frame.url,hit=await evaluate(frame,retryControl,href,null);
      if(!hit || !validFrame(frame) || frame.url!==href) continue;
      for (const point of [hit.warning,hit.button]){
        const visible=await evaluate(main,readiness.inspectLayer,href,point,'usage-review');
        check(visible?.width>0 && visible.height>0,'blocked-retry-button');
      }
      targets.push({frame,href,hit,checkedAt:Date.now()});
    }
    check(exposed() && targets.length===1,'unavailable-retry-button');
    return {...targets[0],panes};
  };
  await until('retry-requested',85000);
  const reordered=hit=>Object.keys(hit).join(',')!=='warning,button' ||
    [hit.warning,hit.button].some(point=>Object.keys(point).join(',')!=='x,y');
  const first=await measure();
  note('retry-geometry',{panes:first.panes,warningVisible:true,uncoveredButton:true,
    hitKeysReordered:reordered(first.hit)});
  check(initialPair(readRows(),readiness),'unverified-retry-pane');
  marker('retry-observed');
  await until('retry-allowed',20000);
  const second=await measure();
  const rows=readRows(),auth=rows.filter(r=>r.event==='retry-authorized');
  const tabs=rows.find(r=>r.event==='retry-tabs-before');
  check(auth.length===1 && !rows.some(e=>e.event==='retry-coverage-lost'||e.event==='retry-pressed') &&
    initialPair(rows.slice(0,rows.indexOf(auth[0])),readiness) &&
    readiness.visiblePair(tabs,second.panes) && exposed() && first.frame===second.frame &&
    first.href===second.href && validFrame(second.frame) && second.frame.url===second.href && !has('quit'),
    'retry-control-changed');
  const pressed=await evaluate(second.frame,retryControl,second.href,
    {allow:'retry-once',checkedAt:second.checkedAt,hit:second.hit});
  // Do not include renderer strings, URLs, coordinates or DOM content in errors.
  if (['frame','control','coverage','request','schema','moved','stale'].includes(pressed?.rejected))
    check(false,'retry-rejected-'+pressed.rejected);
  check(Number.isSafeInteger(pressed?.at) && Object.keys(pressed).length===1,'unproven-retry-press');
  check(pressed.at>auth[0].at,'retry-clock-order');
  note('retry-pressed',{at:pressed.at,hitKeysReordered:reordered(second.hit)});
  marker('retry-finished');
  const end=Date.now()+20000;
  while(Date.now()<end && exposed()){
    const main=wc.mainFrame;
    for(const frame of main.framesInSubtree){
      if(!validFrame(frame) || !readiness.usageFrame(frame.url)) continue;
      const href=frame.url,point=await evaluate(frame,readiness.usagePoint,href);
      if(!point || !validFrame(frame) || frame.url!==href) continue;
      const proof=await evaluate(main,readiness.inspectLayer,href,point,'usage-review');
      if(proof?.width>0 && proof.height>0 && exposed()){
        note('retry-review-ready');
        marker('retry-reviewed');
        return;
      }
    }
    await wait(200);
  }
  check(false,'retry-review-timeout');
}

function verifiedCoreInputs(spec,lab) {
  try {
    if(!same(spec,identity(spec.mode)) || !same(lab.labCore,spec) || lab.releaseEligible!==false ||
       lab.liveBilling!==false || lab.mode!=='development-component-only' || lab.accountScenario!=='loopback-fixture' ||
       lab.supplementalStartup!==undefined || lab.runs.length!==2) return false;
    for(const descriptors of [lab.descriptorHashes,lab.descriptorLfHashes]) {
      if(!same(Object.keys(descriptors).sort(),['desktop-ocr.json','desktop-service.json']) ||
        !Object.values(descriptors).every(v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v))) return false;
    }
    const proof=lab.coreProof;
    const expected={version:spec.version,count:spec.count,tree:spec.tree,extensionJs:spec.extensionJs};
    if (proof?.base!=='2.8.0' || !same(proof.fixture,spec) || !same(proof.snapshot,expected) ||
      proof.testKeyAccepted!==true || proof.installedTrustDenied!==true || proof.installedTrustUnchanged!==true ||
      proof.networkRequests!==0 || proof.isolatedLoader!==true || proof.loaderPending!==true ||
      proof.releaseEligible!==false || !/^[a-f0-9]{64}$/.test(proof.archiveSha256)) return false;
    const [before,after]=lab.runs, rows=after.events, observed=after.componentObservation, previous=before.componentObservation;
    const fixture=lab.provider.syntheticAccount;
    if (before.version!=='2.7.65' || after.version!=='2.8.0' || !same(observed.copy,expected) ||
      observed.unchanged!==true || observed.installed?.vsixSha256!=='96e21e429a58e79532a16fc5926ab8c5be2728ca8821e08e597f39958adb0acb' ||
      previous.unchanged!==true || !same(previous.installed,previous.copy) ||
      previous.installed?.vsixSha256!=='ccb04635356d652794b1a1133ad5c99814d5b281e68a54357804bf59373b996b' ||
      before.events.filter(e=>e.event==='sample-saved').length!==1 ||
      before.events.some(e=>e.event.startsWith('retry-') || e.event==='qa-core-active') ||
      rows.some(e=>['sample-saved','source-open','preview-open','retry-coverage-lost'].includes(e.event)) ||
      fixture.outage!==(spec.mode==='retry'?true:undefined)) return false;
    return true;
  } catch { return false; }
}

// Observational only. This is intentionally ineligible for verifyCorePhase,
// which requires the normal post-update actions and a usable account.
function expiryObservation(lab,readiness) {
  const spec=identity('expiry');
  check(verifiedCoreInputs(spec,lab) && lab.passed===false,'expiry-component');
  const [before,after]=lab.runs, rows=after.events, stats=lab.provider;
  const p=stats.expiry, f=stats.syntheticAccount;
  const inv=lab.inventory, a=inv?.before?.installed, b=inv?.after?.installed;
  check(a?.exact===true && same(a,before.componentObservation.installed.inventory) &&
    same(a,inv.before.installedRecheck) && same(a,inv.before.copy) && same(a,inv.before.copyRecheck) &&
    b?.eligibleForObservation===true && same(b,after.componentObservation.installed.inventory) &&
    same(b,inv.after.installedRecheck) && (b.exact===true || (b.onlyPriorIcon===true && inv.strict==='failed')),
    'expiry-inventory');
  // One genuine first lease, followed by renewal failure with enough lease
  // remaining that the scheduled renewal (one minute before expiry) cannot run.
  const ordered=(...values)=>values.every((n,i)=>Number.isSafeInteger(n) && n>0 && (!i || n>=values[i-1]));
  check(stats.redemptions===1 && stats.fixtureRejectedByInstalledKey===true && stats.entitlements>=1 &&
    f.source==='loopback-fixture' && f.grantsServiceAccess===false && f.liveBilling===false &&
    f.before.invalidSessionRejected===1 && Number.isSafeInteger(f.before.accepted) && f.before.accepted>0 &&
    f.before.rejected===0 && before.phase==='before' && after.phase==='after' &&
    same(f.after,{invalidSessionRejected:0,accepted:0,rejected:0}) && p?.seconds===360 && p.denied===0 &&
    ordered(before.startedAt,p.issuedAt,p.firstLeaseAt,f.before.refusedAt,f.before.firstReadAt,before.closedAt,
      p.firstLeaseAt+360000,after.startedAt,p.firstUnavailableAt,p.lastUnavailableAt,after.closedAt,p.leaseEndsAt-60000) &&
    p.firstLeaseAt+360000<after.startedAt && after.closedAt<p.leaseEndsAt-60000,'expiry-lease');
  const one=event=>{
    const list=rows.filter(e=>e.event===event);
    check(list.length===1 && Number.isSafeInteger(list[0].at),'expiry-event');
    return list[0];
  };
  let pending=0,sessions=0,renewals=0,responses=0;
  for(const row of rows) {
    const name=row.event;
    check(!['expiry-resume','expiry-transport-error','expiry-no-visible-editor','expiry-other-action','lab-billing-rpc','/update','/download-update','explicit-open',
      'expiry-frame-missed','lab-context-unavailable'].includes(name) && !name.startsWith('retry-'),'expiry-interference');
    if (name==='expiry-session-start') {
      check(responses>=1,'expiry-startup-renewal');
      pending++;
    }
    if (name==='expiry-renewal') {
      // Exactly one admission check precedes the first broker call. All
      // additional checks must be inside unfinished /session requests.
      check(row.pending===pending && (renewals ? pending>0 : !pending && !sessions),'expiry-renewal-source');
      renewals++;
    }
    if (name==='expiry-renewed-response') {
      check(responses<renewals && row.status===503 && (!responses || pending>0),'expiry-refresh-status');
      responses++;
    }
    if (name==='expiry-session-end') {
      check(pending>0 && responses>1 && row.status===401,'expiry-session');
      pending--;sessions++;
    }
  }
  const firstSession=rows.find(e=>e.event==='expiry-session-end');
  const core=one('qa-core-active'), start=one('restore-watch-start'), end=one('tabs-at-measurement');
  const final=one('expiry-final-tabs'), geometry=one('pane-geometry');
  check(!pending && sessions>0 && responses===renewals && renewals===p.unavailable && one('/ready').status===200 &&
    one('/workspace-ready').status===200 && core.exactPath===true && core.version===spec.version &&
    [core,firstSession,one('/ready'),one('/workspace-ready'),one('editor-visible'),one('editor-usable')]
      .every(e=>ordered(after.startedAt,e?.at,start.at)) &&
    ordered(start.at,end.at,geometry.at,final.at,one('expiry-saved-on-disk').at,after.closedAt) &&
    end.at-start.at>=readiness.restoreWatchMs,'expiry-presentation');
  const samples=rows.filter(e=>e.event==='expiry-geometry');
  const frames=[...samples,geometry];
  check(samples.length>=2 && samples[0].at<=start.at && ordered(...frames.map(e=>e.at)) &&
    frames.every(e=>e.panes?.length===2) && [start,end,final].every(e=>e.source===1 && e.preview===1 &&
      !e.custom && e.groups?.length===2 && e.groups.filter(g=>g.focused).length===1),'expiry-panes');
  const context=rows.findLast(e=>e.event==='lab-context' && e.at<=final.at);
  check(context?.trusted===true && context.folder===false && context.workspaceFile===false &&
    context.owner===true && context.session===true && context.coreActive===true,'expiry-context');
  const fixed=same(start.groups,end.groups) && same(start.groups,final.groups);
  const pair=fixed && !rows.some(e=>e.event==='restore-interrupted') &&
    frames.every(e=>readiness.visiblePair(final,e.panes)) && readiness.visiblePair(start,geometry.panes) &&
    readiness.visiblePair(end,geometry.panes);
  const i=final.groups.findIndex(g=>g.tabs.includes('source-text'));
  const j=final.groups.findIndex(g=>g.active==='preview');
  const covered=fixed && i>=0 && final.groups[i].active==='welcome' && final.displayed===0 &&
    frames.every(e=>e.panes[i].welcome===true && e.panes[i].sourceHit===false);
  const sourceVisible=fixed && i>=0 && final.groups[i].active==='source-text' && final.displayed===1 &&
    frames.every(e=>e.panes[i].sourceHit===true && e.panes[i].sourceText===true);
  const selected=final.groups.find(g=>g.focused).active;
  const contexts=rows.filter(e=>e.event==='lab-context' && e.at<=final.at);
  const atStart=contexts.findLast(e=>e.at<=start.at);
  const sourceActive=sourceVisible && selected==='source-text' && contexts.length<32 &&
    [atStart,...contexts.filter(e=>e.at>start.at)].every(e=>e?.sampleVisible===true &&
      e.activeEditor==='sample' && e.groups?.length===2 && e.groups.some(g=>g.active && g.selected==='sample-text') &&
      e.groups.some(g=>!g.active && g.selected==='preview'));
  const modelRestored=rows.some(e=>e.event==='restored-content');
  const previewVisible=fixed && j>=0 && rows.some(e=>e.event==='restored-preview-rendered' && e.at<=start.at) &&
    frames.every(e=>e.panes[j].previewHit===true && e.panes[j].previewText===true);
  const noOverlay=!rows.some(e=>e.event==='lab-context' && e.groups?.some(g=>g.selected==='welcome')) &&
    [start,end,final].every(e=>e.groups.every(g=>!g.tabs.includes('welcome'))) &&
    frames.every(e=>e.panes.every(p=>p.welcome===false));
  const surfaces=rows.filter(e=>e.at<=final.at && (e.event==='lab-surfaces' || e.event==='lab-surfaces-unavailable'));
  const last=surfaces.at(-1);
  const noTerms=surfaces.length>0 && surfaces.length<32 && geometry.review===false && surfaces.every(e=>e.event==='lab-surfaces' &&
    Array.isArray(e.snapshots) && e.snapshots.every(s=>!s.terms && !s.active));
  const retryFrames=frames.filter(e=>e.sidebarRetry===true).length;
  // The sidebar may finish resolving after the editor is visible. Require a
  // positive final hit and a second one in the watch, independently of the
  // typed Home status. A marker merely present in the DOM is insufficient.
  const retryVisible=last?.visible===true && last.unavailable===0 && Array.isArray(last.snapshots) &&
    last.snapshots.filter(s=>s.home && s.uninitialized && s.unavailable==='sidebar' &&
      s.retry==='sidebar' && !s.active && !s.terms).length===1 &&
    geometry.sidebarRetry===true && samples.at(-1).sidebarRetry===true && samples.at(-1).at<geometry.at;
  const comparisonPassed=pair && sourceActive && modelRestored && previewVisible && noOverlay && noTerms && retryVisible;
  return {diagnosticOnly:true,releaseEligible:false,inventoryExact:b.exact,
    sourceActive,noOverlay,noTerms,retryFrames,retryVisible,comparisonPassed,
    renewal503:renewals,session401:sessions,billingRequests:0,coreReady:true,workspaceReady:true,
    savedOnDisk:true,modelRestored,
    watchMs:end.at-start.at,frames:frames.length,
    maxFrameGapMs:Math.max(...samples.map((e,k)=>frames[k+1].at-e.at)),
    activeEditor:context.activeEditor,selected,
    sourceTab:i>=0,sourceVisible,coveredByWelcome:covered,pairVisible:pair,
    previewVisible};
}

function verifyCorePhase(spec,lab,readiness) {
  try {
    if (!verifiedCoreInputs(spec,lab) || spec.mode==='expiry' || lab.provider.expiry!==undefined) return false;
    const after=lab.runs[1], rows=after.events, fixture=lab.provider.syntheticAccount;
    const one=key=>{
      const found=rows.filter(e=>e.event===key);
      if(found.length!==1 || !Number.isSafeInteger(found[0].at)) throw Error('Expected exactly one observation');
      return found[0];
    };
    const core=one('qa-core-active'),start=one('restore-watch-start'),final=one('tabs-before-explicit-open');
    if(core.version!==spec.version || core.exactPath!==true || core.at>start.at || !readiness.stableReview(after) ||
       final.groups.some(g=>g.tabs.includes('welcome')) || !same(final.groups,start.groups) ||
       !rowsBeforeOpenClear(rows)) return false;
    if(spec.mode==='active') return !rows.some(e=>e.event.startsWith('retry-'));
    const at=rows.indexOf(one('retry-authorized'));
    const initial=rows.slice(0,at);
    if(!initialPair(initial,readiness)) return false;
    const last=initial.findLast(e=>e.event==='lab-surfaces'||e.event==='lab-surfaces-unavailable');
    return last?.event==='lab-surfaces' && last.visible===true && last.snapshots.filter(s=>
      s.home && s.uninitialized && s.unavailable==='sidebar' && s.retry==='sidebar' && !s.terms && !s.active).length===1 &&
      last.at>=fixture.after.unavailableAt && one('retry-geometry').at<=fixture.after.restoredAt &&
      one('retry-review-ready').at>=fixture.after.firstReadAt &&
      one('pane-geometry').at-one('retry-review-ready').at>=readiness.restoreWatchMs;
  } catch { return false; }
}
function rowsBeforeOpenClear(rows) {
  const at=rows.findIndex(e=>e.event==='explicit-open');
  if(at<0) return false;
  const events=rows.slice(0,at);
  return ['restored-content','restored-source','restored-preview'].every(event=>events.some(e=>e.event===event)) &&
    !events.some(e=>e.event==='lab-context' && e.groups?.some(g=>g.selected==='welcome'));
}
module.exports={identity,observedTree,testEnvelope,stageWithLoader,stageTestCore,archiveScript,retryControl,initialPair,
  retryExperiment,verifyCorePhase,expiryObservation,expiryRetry};
