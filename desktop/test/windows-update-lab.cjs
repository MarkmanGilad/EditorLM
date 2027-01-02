'use strict';
// Guest entry point, staged and verified by windows-isolated-update.ps1.
// The installed product and its security configuration are never patched.
// Exercise a temporary binary copy, then independently run ONLY the original
// local lab media. Neither the downloaded file nor a marked copy is executed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const {setTimeout:wait} = require('node:timers/promises');
const {startLab,integrityRejected,stageAccount,verifiedAccount} = require('./windows-update-lab-provider.cjs');
const {windowWitness,verifiedWindow} = require('./windows-update-lab-native.cjs');
const {visiblePair,requiresReview,stableReview,observedComponent,inspectInstalled,inventoryReference} = require('./windows-update-lab-readiness.cjs');
const {repeatId,repetitions,aggregate,timings}=require('./windows-update-lab-startup.cjs');
const join = path.join, real = fs.realpathSync.native;
const text = f => fs.readFileSync(f,'utf8').replace(/^\ufeff/,'');
const json = f => JSON.parse(text(f));
const write = (f,v) => fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
async function digest(file) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file,{highWaterMark:1048576})) h.update(c);
  return h.digest('hex');
}
function check(state, code) {
  if (!state) throw Object.assign(Error(code),{labError:code});
}
const root = real(os.tmpdir()), report = process.env.EDITORLM_TEST_REPORT;
const guestRoot = path.dirname(__dirname);
const cfg = json(join(__dirname,'input.json'));
const {base,target,revision} = cfg;
let inventoryReferences;
const profile = join(root,'profile'), home = join(root,'home'), probe = join(root,'probe');
const extensions = join(home,'.editorlm-desktop/extensions');
const install = join(process.env.LOCALAPPDATA,'Programs/EditorLM Desktop');
const original = join(install,'resources/app');
const access = join(original,'out/editorlm-access');
const assets = join(guestRoot,'offline-qa-media');
const filename = 'EditorLM-Setup-'+target+'.exe', media = join(assets,filename);
const downloaded = join(home,'Downloads/EditorLM Updates',filename);
const setup = join(root,'setup.log');
const codex = 'openai.chatgpt', voice = 'openai.codex-audio';
const sample = join(home,'Documents/sample/work/sample.md');
const checks = {};
const result = {revision,runId:cfg.runId,checks,passed:false,registration:'loopback-test-double',urlDelivery:'second-instance',
  confirmation:'application-test-double',handoff:'isolated-supervisor',installSource:'independent-local-media',
  protocolChecks:[],protocolRegistration:'validated-inert-copy',relaunch:'explicit-copy',windowRestore:'not-run',previewRestore:'not-run',runs:[]};
const cycles=[], configurationSha256={};
const save = () => {
  write(join(report,'lab-result.json'),result);
  if (cfg.measureStartup!==true) return;
  const runs=[...result.runs,...cycles];
  write(join(report,'startup-observations.json'),{
    schema:'editorlm.qa.startup.v1',runId:cfg.runId,revision,base,target,releaseEligible:false,
    windowKind:'no-workspace',provider:'loopback',codex:'signed-out',systemReboot:false,
    before:aggregate(runs,'before'),after:aggregate(runs,'after'),configurationSha256,
    evidence:cycles
  });
};
function registrationStamp() {
  // This is the isolated synthetic profile. Do not read registration data.
  return ['config.toml','config.toml.editorlm-receipt.json'].map(name=>{
    const file=join(profile,'agents','codex',name);
    if (!fs.existsSync(file)) return '';
    const st=fs.lstatSync(file,{bigint:true});
    check(st.isFile(),'unexpected-registration-file');
    return [st.ino,st.mtimeNs,st.size].join('/');
  });
}
function stage(name) {result.stage=name;save();console.log(name);}
function passed(name) {checks[name]=true;save();}
const copyPath = phase => join(root,'copy-'+phase);
function offline() {
  const networks = Object.values(os.networkInterfaces()).flat().filter(x=>!x.internal);
  check(!networks.length,'network-connected');
}
const env = {HOME:home,USERPROFILE:home,APPDATA:join(home,'Roaming'),LOCALAPPDATA:join(home,'Local'),
  CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:join(home,'.claude'),GIT_CONFIG_GLOBAL:join(home,'empty.gitconfig'),
  GIT_TERMINAL_PROMPT:'0',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',
  NO_PROXY:'127.0.0.1,localhost',PYTHONDONTWRITEBYTECODE:'1',TEMP:root,TMP:root,TMPDIR:root,
  LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8'};
for (const key of ['PATH','SystemRoot','WINDIR','SystemDrive','ComSpec','PATHEXT','PROCESSOR_ARCHITECTURE',
    'ProgramFiles','ProgramFiles(x86)','ProgramData']) if (process.env[key]) env[key]=process.env[key];

function verifyScope() {
  check(process.platform === 'win32' && process.env.USERNAME === 'Tester' &&
    process.env.USERPROFILE === 'C:\\Users\\Tester' &&
    !path.relative(join(process.env.USERPROFILE,'AppData/Local'), process.env.LOCALAPPDATA) &&
    /^elm-[a-zA-Z0-9]{6}$/.test(path.basename(root)) &&
    /^elm-[a-zA-Z0-9]{6}$/.test(path.basename(guestRoot)) &&
    /^upd-[a-f0-9]{10}$/.test(path.basename(__dirname)) &&
    !path.relative(path.dirname(root),path.dirname(guestRoot)) &&
    !path.relative(join(process.env.LOCALAPPDATA,'Temp'),path.dirname(root)) &&
    !path.relative(real(__dirname),__dirname) && !path.relative(real(assets),assets) &&
    !path.relative(real(install),install) && !path.relative(real(media),media) &&
    !path.relative(join(__dirname,'node.exe'),process.execPath) &&
    !path.relative(join(__dirname,'test-reports'),path.dirname(path.dirname(real(report)))) &&
    !fs.existsSync(join(process.env.APPDATA,'EditorLM','desktop-account.bin')) &&
    !/dropbox/i.test(root),'not-guest-lab');
  const local = join(guestRoot,'new-lab.json');
  check(fs.lstatSync(local).isFile() && !path.relative(real(local),local),'guest-marker');
  const marker = json(local);
  check(/^\d{4}-\d\d-\d\d\/\d{6}-[\w-]+$/.test(cfg.runId) && marker.runId === cfg.runId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(cfg.vmId) &&
    marker.id === cfg.vmId && cfg.diskId && marker.diskId === cfg.diskId,'guest-identity');
  for (const v of [base,target]) check(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(v),'invalid-version');
  check(/^[a-f0-9]{64}$/.test(cfg.sha256) && /^[a-f0-9]{40}$/.test(revision),'missing-build-identity');
  check(!fs.existsSync(media+':Zone.Identifier') && fs.lstatSync(media).isFile(),'marked-lab-media');
  offline();
}

// The physical URI handler is only read. No invocation or registry rewrite.
// Inno runs with original lab media after the exercise has stopped completely.
function windows(checkpoint) {
  const shouldInstall = checkpoint==='before-install';
  verifyScope();
  const ps = [
    "$ErrorActionPreference='Stop'",
    "$machine=Get-CimInstance -ClassName Win32_ComputerSystem",
    "if($machine.Model -ne 'Virtual Machine' -or $machine.Manufacturer -ne 'Microsoft Corporation'){throw 'Not VM'}",
    "if(@(Get-Process -Name EditorLM,VSCodium,setup,'EditorLM-Setup*' -ErrorAction SilentlyContinue).Count){throw 'Busy'}",
    "$key=Get-Item -LiteralPath 'HKCU:\\Software\\Classes\\editorlm\\shell\\open\\command'",
    "$quote=[char]34",
    "$expected=[string]$quote + (Join-Path $env:LOCALAPPDATA 'Programs\\EditorLM Desktop\\EditorLM.exe') + $quote + ' --open-url -- ' + $quote + '%1' + $quote",
    "$scheme=Get-Item -LiteralPath 'HKCU:\\Software\\Classes\\editorlm'",
    "if($key.GetValue('') -cne $expected -or $scheme.GetValueNames() -cnotcontains 'URL Protocol' -or $scheme.GetValue('URL Protocol') -cne ''){throw 'Protocol'}",
    "[Console]::WriteLine('protocol-verified')",
    ...(shouldInstall ? [
      "$f=Get-Item -LiteralPath $env:ELM_LAB_LOCAL_SETUP",
      "if($f.LinkType -or @(Get-Item -LiteralPath $f.FullName -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count){throw 'Unsafe media'}",
      "$s=[IO.File]::OpenRead($f.FullName)",
      "try{",
      "$hash=[Security.Cryptography.SHA256]::Create()",
      "try{if([BitConverter]::ToString($hash.ComputeHash($s)).Replace('-','') -ne $env:ELM_LAB_PIN){throw 'Wrong media'}}finally{$hash.Dispose()}",
      "$log='/LOG='+$quote+$env:ELM_LAB_LOG+$quote",
      "$timer=[Diagnostics.Stopwatch]::StartNew()",
      "$proc=Start-Process -FilePath $f.FullName -WindowStyle Hidden -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-',$log) -PassThru",
      "[void]$proc.Handle",
      "$finished=$proc.WaitForExit([int][Math]::Max(0L,(600000L-$timer.ElapsedMilliseconds)))",
      "$code=if($finished){$proc.ExitCode}else{$null}",
      "$timer.Stop()",
      "[Console]::WriteLine((@{timedOut=!$finished;elapsedMs=$timer.ElapsedMilliseconds;exitCode=$code}|ConvertTo-Json -Compress))",
      "if(!$finished){throw 'Install timeout'}",
      "if($code -isnot [int] -or $code -ne 0){throw 'Install failed'}",
      "}finally{$s.Dispose()}",
    ] : []),
  ].join('\n');
  const response = spawnSync(join(process.env.WINDIR,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,stdio:'pipe',encoding:'utf8',
      env:{...process.env,ELM_LAB_LOCAL_SETUP:media,ELM_LAB_PIN:cfg.sha256,ELM_LAB_LOG:setup}});
  const output=(response.stdout || '').trim().split(/\r?\n/);
  if (output[0]==='protocol-verified') result.protocolChecks.push(checkpoint);
  if (shouldInstall && output[1]) {
    const {timedOut,elapsedMs,exitCode} = JSON.parse(output[1]);
    result.installation={timedOut,elapsedMs,exitCode};
  }
  if (response.status !== 0) {
    result.platformFailure=(response.stderr||'').match(/Wrong media|Unsafe media|Not VM|Busy|Protocol|Install failed|Install timeout/)?.[0] || 'system';
    check(false,result.installation?.timedOut ? 'silent-install-timeout' : shouldInstall?'silent-install':'platform-verification');
  }
  check(output[0]==='protocol-verified','missing-protocol-check');
  if (shouldInstall) {
    const timing = result.installation;
    check(timing?.timedOut===false && timing.exitCode===0 && Number.isSafeInteger(timing.elapsedMs) &&
      timing.elapsedMs>0 && timing.elapsedMs<=600000,'missing-install-timing');
  }
}

function verifyApp(version) {
  check(json(join(access,'product-version.json')).version === version &&
    json(join(original,'extensions/editorlm/package.json')).version === version,'installed-version');
  const source=version===base && cfg.baseAccess ? cfg.baseAccess : cfg.source;
  const keys = Object.keys(source);
  for (const name of ['gate.cjs','updates.cjs','startup-timing.cjs','session-broker.cjs','lease.cjs',
      'prepare-agents.cjs','agent-selection.cjs','windows-update.cjs','update-progress.cjs','save-before-lock.cjs',
      'agents.json','codex-audio.json']) check(keys.includes(name),'missing-source-pin');
  for (const name of keys) {
    check(/^[a-z0-9.-]+$/.test(name) && sha(text(join(access,name)).replace(/\r\n/g,'\n')) === source[name],
      'source-mismatch-'+name);
  }
  const production = json(join(access,'deployment.json'));
  check(new URL(production.origin).protocol === 'https:' && production.publicKey &&
    !fs.existsSync(join(access,'native-update-probe.cjs')),'unexpected-production-config');
  return Object.fromEntries(['package.json','out/main.js','out/mainImpl.js','out/editorlm-access/deployment.json',
    'out/editorlm-access/component-trust.json','out/editorlm-access/gate.cjs','out/editorlm-access/windows-update.cjs',
    'out/editorlm-access/updates.cjs','out/vs/workbench/workbench.desktop.main.js'].map(n=>[n,sha(fs.readFileSync(join(original,n)))]));
}

async function makeCopy(phase, deployment, pins, account) {
  const core=phase==='after' && cfg.labCore;
  const dir = copyPath(phase);
  check(!fs.existsSync(dir),'copy-exists');
  fs.cpSync(install,dir,{recursive:true,force:false,errorOnExist:true,filter:from => {
    const rel = path.relative(install,from).replaceAll('\\','/');
    // The new copy has no copy of the source extension when selecting an
    // independently verified lab core. Never overwrite an installed file.
    if (core && rel==='resources/app/extensions/editorlm') return false;
    // The two operator descriptors are not part of the shared VSIX.
    if (account && /^resources\/app\/extensions\/editorlm\/desktop-(service|ocr)\.json$/i.test(rel)) return false;
    if (/^resources\/app\/editorlm-runtime\/(?:office|ffmpeg|pandoc)(?:\/|$)/i.test(rel) ||
        /^(?:unins\d+.*|data)$/i.test(rel)) return false;
    const st = fs.lstatSync(from);
    check(st.isFile() || st.isDirectory(),'unsafe-copy-link');
    return true;
  }});
  const app = join(dir,'resources/app'), out = join(app,'out');
  // --extensionDevelopmentPath forces an extension-development window,
  // whose restore policy is distinct from a user's ordinary editor.
  fs.cpSync(probe,join(app,'extensions','lab-only.update-observer'),{recursive:true,errorOnExist:true,force:false});
  for (const [name,hash] of Object.entries(pins)) check(sha(fs.readFileSync(join(app,name))) === hash,'copy-drift');
  const manifest = json(join(app,'package.json'));
  check(/^\.?\/?out\/main\.js$/.test(manifest.main),'unexpected-entry');
  manifest.main='./out/lab.mjs';
  write(join(app,'package.json'),manifest);
  fs.copyFileSync(join(__dirname,'windows-update-lab-main.cjs'),join(out,'lab.cjs'),fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(join(__dirname,'windows-update-lab-readiness.cjs'),join(out,'lab-observer.cjs'),fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(join(__dirname,'windows-update-lab-startup.cjs'),join(out,'lab-startup.cjs'),fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(join(out,'lab.mjs'),"import './lab.cjs';\nimport './main.js';\n",{flag:'wx'});
  write(join(out,'editorlm-access/deployment.json'),deployment);
  if (core) {
    check(account && !fs.existsSync(join(app,'extensions/editorlm')),'nonempty-fixture-core');
    fs.copyFileSync(join(__dirname,'windows-update-lab-isolation.cjs'),join(out,'lab-isolation.cjs'),fs.constants.COPYFILE_EXCL);
    result.coreProof=await require('./windows-update-lab-isolation.cjs').stageTestCore({
      app,original,root,file:join(assets,'editorlm-2.8.2.vsix'),mode:core.mode,env});
    save();
  }
  if (account) stageAccount(app,deployment.origin,account.stage(phase));
}

function registryEvidence(pin, audioVersion) {
  const entries = json(join(extensions,'extensions.json'));
  const result = {};
  for (const [id,version] of [[codex,pin],[voice,audioVersion]]) {
    const rows = entries.filter(r=>r.identifier?.id === id);
    check(rows.length === 1 && rows[0].version === version,'extension-registry');
    const folder = rows[0].relativeLocation || path.basename(rows[0].location.path);
    check(folder === path.basename(folder) && folder.startsWith(id+'-'),'extension-location');
    const base = join(extensions,folder);
    const manifest = join(base,'package.json');
    const stat = fs.statSync(base,{bigint:true});
    result[id] = {version,created:stat.birthtimeNs.toString(),inode:stat.ino.toString(),
      manifest:sha(fs.readFileSync(manifest))};
  }
  check(!entries.some(r=>r.identifier?.id === 'anthropic.claude-code'),'unrequested-agent');
  return result;
}
const history = phase => {
  const file = join(root,phase+'.events');
  return !fs.existsSync(file) ? [] : text(file).trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
};
async function launch(phase, version, deployment, stats, repeat=0, account) {
  const name=repeatId(phase,repeat?String(repeat):undefined);
  const initial=phase==='before' && !repeat;
  stage((repeat?'reuse-':'copy-')+name);
  const pins = verifyApp(version);
  const core=phase==='after' && cfg.labCore;
  const isolation=core && require('./windows-update-lab-isolation.cjs');
  const audit=Boolean(inventoryReferences);
  const inspect=(dir,key)=>{
    if (!audit) return observedComponent(dir,version);
    return inspectInstalled(dir,version,inventoryReferences[phase],record=>{
      const block=result.inventory[phase];
      check(!Object.hasOwn(block,key),'duplicate-inventory-measurement');
      block[key]=record;
      if (!record.exact) result.inventory.strict='failed';
      save();
    });
  };
  // Check the untouched installation before even making the disposable copy.
  const first=audit?inspect(original,'installed'):null;
  const observedCopy=key=>core ?
    isolation.observedTree(join(copyPath(phase),'resources/app/extensions/editorlm'),core) :
    inspect(join(copyPath(phase),'resources/app'),key);
  if (!repeat) await makeCopy(phase,deployment,pins,account);
  else {
    check(cfg.measureStartup===true && cfg.nativeRelaunch!==true,'unexpected-timing-attempt');
    verifyScope();
    const dir=copyPath(phase);
    check(!path.relative(real(dir),dir) && !path.relative(real(join(dir,'EditorLM.exe')),join(dir,'EditorLM.exe')),
      'unsafe-lab-copy');
  }
  offline();
  const run = {phase,version};
  if (!repeat && !cfg.measureStartup) {
    const installed=first||observedComponent(original,version);
    const copy=observedCopy('copy');
    check(JSON.stringify(core?result.coreProof.snapshot:installed)===JSON.stringify(copy),'component-observation-mismatch');
    run.componentObservation={installed,copy};
  }
  if (repeat) {run.repeat=repeat;cycles.push(run);}
  else result.runs.push(run);
  stage('launch-'+name);
  const registration=cfg.measureStartup?registrationStamp():null;
  const clock = join(profile,'startup-timing.json');
  const previous = fs.existsSync(clock) ? fs.statSync(clock).mtimeMs : 0;
  const start = Date.now();
  run.startedAt=start;
  const child = spawn(join(copyPath(phase),'EditorLM.exe'),[
    '--user-data-dir='+profile,'--extensions-dir='+extensions,
    '--locale=en',...(initial?['--new-window']:[]),'--skip-welcome','--skip-release-notes','--disable-telemetry','--disable-updates','--disable-gpu'
  ],{cwd:home,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,EDITORLM_LAB_STAGE:phase,
    ...(repeat?{EDITORLM_LAB_REPEAT:String(repeat)}:{}),
    ...(initial?{EDITORLM_SETUP_SIGN_IN:'1',EDITORLM_SETUP_AGENTS:codex}:{})}});
  const tags = new Set();
  for (const stream of [child.stdout,child.stderr]) stream.on('data',b=>{
    for (const hit of b.toString().matchAll(/MODULE_NOT_FOUND|ERR_[A-Z_]{2,48}|EACCES|ENOENT|EPERM|SyntaxError|TypeError|ReferenceError/g)) tags.add(hit[0]);
  });
  let stopped = false;
  child.once('error',()=>{stopped=true;});
  child.once('exit',()=>{stopped=true;});
  let last = -1, transferred = false, retryAuthorized=false;
  try {
    while (!stopped && Date.now()-start < (repeat?145000:330000)) {
      await wait(750);
      if (cfg.syntheticAccount) offline();
      const lines = history(name);
      if (core?.mode==='retry' && !retryAuthorized && fs.existsSync(join(root,'after-retry-observed'))) {
        verifyScope();
        const proof=stats.syntheticAccount;
        check(proof?.outage===true && proof.after.unavailableCount>0 && !proof.after.accepted &&
          proof.before.invalidSessionRejected===1 && proof.after.invalidSessionRejected===1 &&
          proof.before.rejected===0 && proof.after.rejected===0 && proof.before.accepted>0 &&
          text(sample)==='# QA draft\n\nSaved text.\nPreserved after update.\n' &&
          result.runs[0].events.filter(e=>e.event==='sample-saved').length===1 &&
          isolation.initialPair(lines,require('./windows-update-lab-readiness.cjs')),'invalid-retry-observation');
        const restoredAt=account.restore();
        check(Number.isSafeInteger(restoredAt) && restoredAt>=proof.after.lastUnavailableAt,'invalid-restoration');
        retryAuthorized=true;
        fs.appendFileSync(join(root,'after.events'),JSON.stringify({event:'retry-authorized',at:Date.now()})+'\n');
        fs.writeFileSync(join(root,'after-retry-allowed'),'1',{flag:'wx'});
      }
      if (initial && !transferred && fs.existsSync(join(root,'before-handoff-request'))) {
        // Only this test supervisor can accept the lab request. There is no
        // path or executable argument in the request. It never opens a file.
        verifyScope();
        check(!path.relative(real(downloaded),downloaded) && /^ZoneId=3\s*$/mi.test(text(downloaded+':Zone.Identifier')) &&
          fs.statSync(downloaded).size===fs.statSync(media).size && path.relative(media,downloaded) !== '' &&
          await digest(downloaded)===cfg.sha256 && await digest(media)===cfg.sha256,'supervisor-digest');
        check(text(sample)==='# QA draft\n\nSaved text.\nPreserved after update.\n','supervisor-save');
        result.transfer = {mediaSha256:cfg.sha256,downloadSha256:cfg.sha256,bytes:fs.statSync(media).size,
          zone:3,acceptedAt:Date.now(),downloadLaunched:false};
        save();
        fs.writeFileSync(join(root,'before-handoff-accepted'),'1',{flag:'wx'});
        transferred = true;
      }
      if (lines.length !== last) {
        run.events = lines;last=lines.length;save();
        if (lines.some(r=>r.event.startsWith('probe-error-') || r.event==='error' ||
            /^\/workspace-(?:failed|trust|consent|agent-recovery)$/.test(r.event))) break;
      }
    }
  } finally {
    if (!stopped) {
      const quit = join(root,name+'-quit');
      if (!fs.existsSync(quit)) fs.writeFileSync(quit,'1',{flag:'wx'});
      for(let n=0; !stopped && n<50; n++) await wait(230);
      if (!stopped && child.pid) {
        // This PID is our disposable test copy only. Never kill Setup or the installed application.
        spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:20000,stdio:'ignore'});
        check(false,'lab-copy-did-not-close');
      }
    }
    run.elapsedMs=Date.now()-start;
    run.events=history(name);
    if (registration) {
      const now=registrationStamp();
      run.registrationChanged={config:now[0]!==registration[0],receipt:now[1]!==registration[1],receiptPresent:!!now[1]};
    }
    run.exitCode=child.exitCode;
    run.closedAt=Date.now();
    run.startup=fs.existsSync(clock) && fs.statSync(clock).mtimeMs>previous ? json(clock) : {};
    run.errors=[...tags].sort();
    save();
  }
  stage('assert-'+name);
  const has = name => run.events.some(e=>e.event===name);
  const ok = name => run.events.some(e=>e.event===name && e.status === 200);
  const progress = (number, value) => run.events.some(e=>e.event==='progress' && e.number===number && e.phase===value);
  check(JSON.stringify(verifyApp(version)) === JSON.stringify(pins),'installed-files-changed');
  if (run.componentObservation) {
    const installed=inspect(original,'installedRecheck');
    const copy=observedCopy('copyRecheck');
    check(JSON.stringify({installed,copy})===JSON.stringify(run.componentObservation),'observed-component-changed');
    run.componentObservation.unchanged=true;
    save();
  }
  if (repeat) {
    // The separate diagnostic preserves all attempts. A missed frame or
    // lost tab is not converted into a successful readiness observation.
    check(!has('explicit-open') && !has('sample-saved') && !has('inert-handoff'),'unexpected-repeated-action');
    run.panesVisible=visiblePair(run.events.find(e=>e.event==='repeat-tabs'),
      run.events.find(e=>e.event==='pane-geometry')?.panes);
    save();
    return;
  }
  check(run.exitCode === 0 && !has('error') && !run.events.some(e=>e.event.startsWith('probe-error-')),'editor-test-incomplete');
  check(has('observed-quit-request') && has('observed-window-closed'),'missing-quit-events');
  check(has('active-core-agent') && ok('/ready') && ok('/workspace-ready') &&
        run.startup.ready && run.startup.core && !run.startup.failed,'readiness');
  const registrations=run.events.filter(e=>e.event==='protocol-registration-isolated');
  check(registrations.length===1 && registrations[0].exactArguments===true,'unexpected-registration-arguments');
  check(has('present-request') && has('editor-visible') &&
    run.events.some(e=>e.event==='editor-usable' && e.extensionId===codex && e.assistant===true &&
      e.activeFrame===true && e.unobscured===true && e.width>0 && e.height>0 && e.login===true) &&
    run.events.findIndex(e=>e.event==='present-request')<run.events.findIndex(e=>e.event==='editor-visible') &&
    !run.events.some(e=> /^(recovery|\/workspace-(failed|trust|consent|agent-recovery))$/.test(e.event)),'window-usability');
  check(stats.redemptions===1 && stats.browserReturns===1 && stats.fixtureRejectedByInstalledKey,'callback-isolation');
  const expiry=core?.mode==='expiry';
  const tabs=run.events.find(e=>e.event===(phase==='before'?'dirty-tab-counts':expiry?'expiry-final-tabs':'tabs-before-explicit-open'));
  const panes=run.events.find(e=>e.event==='pane-geometry')?.panes;
  run.panesVisible=visiblePair(tabs,panes);
  run.windowKind='no-workspace';
  run.opening=timings(run);
  save();
  if (phase === 'before') {
    check(has('qa-browser-return') && run.events.some(e=>e.event==='callback-child-exit' && e.ok),'no-second-instance');
    passed('browserCallback');
    passed('editorReady');
    check(has('dirty-markdown-with-preview') && has('verified-cancel') && progress(1,'downloading') &&
          stats.disconnections===1,'cancellation');
    passed('cancel');
    check(has('verified-bad') && progress(2,'failed') &&
      integrityRejected(stats,run.events,json(join(root,'lab.json')).offer),'integrity');
    passed('corruptionRejected');
    check(await digest(downloaded)===cfg.sha256 && /^ZoneId=3\s*$/mi.test(text(downloaded+':Zone.Identifier')) &&
          stats.downloads===3 && stats.grants===3,'download-verification');
    passed('verifiedDownload');
    check(has('fixture-later') && has('verified-later'),'defer');passed('deferred');
    check(has('fixture-save') && has('edit-on-disk') && has('verified-stopped') && text(sample)==='# QA draft\n\nSaved text.\nPreserved after update.\n','saved-buffer');
    passed('saved');
    check(progress(4,'windowsStopped') && run.events.filter(e=>e.event==='inert-handoff').length===1,'handoff');
    passed('handoffStopped');
    check(transferred && !fs.existsSync(join(root,'before-quit')) && has('lab-transfer-accepted') &&
      has('gate-quit') && run.events.filter(e=>e.event==='sample-saved').length===1,'normal-update-quit');
    passed('gateQuit');
  } else {
    if (expiry) {
      check(has('expiry-saved-on-disk') && !has('explicit-open') && !has('sample-saved') &&
        !run.startup.agentDownload && !run.startup.agentFiles && !run.startup.componentDownload,'expiry-reopen');
      return;
    }
    check(has('verified-saved-document') && !run.startup.agentDownload && !run.startup.agentFiles &&
      !run.startup.componentDownload && !run.startup.failed,'reopen');
    result.windowRestore=run.panesVisible && has('restored-source')?'observed':'unverified';
    result.previewRestore=has('restored-preview') && has('restored-preview-rendered')?'observed':'unverified';
    passed('reopened');
    passed('savedContentAfterExplicitOpen');
  }
}

// A separate guest exercises the installed launcher's real shell path, using
// only independently supplied, unmarked QA media. No copied gate, test
// account, UI input, post-install command or replacement executor is used.
// The observer records positive process and account-window observations
// separately. It never closes, relaunches or answers anything on timeout.
async function nativeRelaunch() {
  const n = result.native = {launcherVerified:false,launcherStarted:false};
  Object.assign(result,{registration:'not-run',urlDelivery:'not-run',confirmation:'not-run',
    handoff:'installed-openWindowsUpdate',protocolRegistration:'installed',relaunch:'installer'});
  stage('observe-native-launch');
  const tmp=join(guestRoot,'relaunch-temp');
  fs.mkdirSync(tmp); // exclusive; never reuse logs from another installation
  check(!path.relative(real(tmp),tmp) && !fs.readdirSync(tmp).length,'native-tmp');
  const {openWindowsUpdate}=require(join(access,'windows-update.cjs'));
  const observe = String.raw`
$ErrorActionPreference='Stop'
$file=$env:ELM_LAB_LOCAL_SETUP
$name=[IO.Path]::GetFileNameWithoutExtension($file)
$exe=Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop\EditorLM.exe'
$profile=Join-Path $env:APPDATA 'EditorLM'
$temp=Get-Item -LiteralPath $env:ELM_LAB_NEW_TMP
$priorFiles=@(Get-ChildItem -LiteralPath $temp.FullName -Force).Count
$priorEditors=@(Get-Process -Name EditorLM,VSCodium,setup,'EditorLM-Setup*' -ErrorAction SilentlyContinue).Count
if($temp.LinkType -or $priorFiles -or $priorEditors -or (Test-Path -LiteralPath $profile) -or (Get-Item -LiteralPath $file).LinkType -or
   @(Get-Item -LiteralPath $file -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count -or
   @(Get-Process -Name EditorLM,$name -ErrorAction SilentlyContinue).Count){throw 'Unexpected process or media'}
$watch=[Diagnostics.Stopwatch]::StartNew()
$observed=[ordered]@{timedOut=$true;exactSetupCommand=$false;accountWindow=$false;processObserved=$false;profileClean=$true;
  priorFiles=$priorFiles;priorEditors=$priorEditors;armedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();
  setupAt=$null;editorAt=$null;exitedAt=$null;finishedAt=$null;
  setupMs=$null;processMs=$null;windowMs=$null;exitMs=$null;exitCode=$null;protocolVerified=$false}
[Console]::Out.WriteLine('armed')
while($watch.ElapsedMilliseconds -lt 600000){
  if(!$installer){
    $found=@(Get-Process -Name $name -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $file})
    if($found.Count -gt 1){throw 'Multiple installers'}
    if($found.Count -eq 1){
      $installer=$found[0]
      [void]$installer.Handle
      $observed.setupAt=([DateTimeOffset]$installer.StartTime).ToUnixTimeMilliseconds()
      $observed.setupMs=$watch.ElapsedMilliseconds
      $observed.setupObservedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $item=Get-CimInstance Win32_Process -Filter ('ProcessId='+$installer.Id)
      $observed.exactSetupCommand=$item.ExecutablePath -eq $file -and
        $item.CommandLine -cmatch '\s/SILENT /NORESTART /SP- /EDITORLMUPDATE=1\s*$'
    }
  }
  $editors=@(Get-Process -Name EditorLM -ErrorAction SilentlyContinue|Sort-Object StartTime)
  foreach($p in $editors){
    if($p.Path -ne $exe -or $p.SessionId -ne 0){throw 'Unexpected executable'}
    if(!$observed.processObserved){
      $observed.processObserved=$true
      $observed.processMs=$watch.ElapsedMilliseconds
      $observed.editorAt=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
    }
    if(!$observed.accountWindow -and $p.MainWindowHandle -ne [IntPtr]::Zero -and
       $p.MainWindowTitle -ceq 'חשבון EditorLM Desktop'){
      $observed.accountWindow=$true
      $observed.windowMs=$watch.ElapsedMilliseconds
    }
  }
  if($installer -and !$observed.exitMs -and $installer.HasExited){
    $observed.exitMs=$watch.ElapsedMilliseconds
    $observed.exitCode=$installer.ExitCode
    $observed.exitedAt=([DateTimeOffset]$installer.ExitTime).ToUnixTimeMilliseconds()
  }
  if($observed.exitMs -and ($observed.accountWindow -or ($watch.ElapsedMilliseconds-$observed.exitMs -ge 40000))){
    $observed.timedOut=$false
    break
  }
  Start-Sleep -Milliseconds 225
}
$observed.profileClean=!(Test-Path -LiteralPath (Join-Path $profile 'desktop-account.bin'))
$quote=[char]34
$expected=[string]$quote+$exe+$quote+' --open-url -- '+$quote+'%1'+$quote
$observed.protocolVerified=(Get-Item -LiteralPath 'HKCU:\Software\Classes\editorlm\shell\open\command').GetValue('') -ceq $expected
$observed.totalMs=$watch.ElapsedMilliseconds
$observed.finishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
[Console]::Out.WriteLine(($observed|ConvertTo-Json -Compress))`;
  const watcher=spawn(join(process.env.WINDIR,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',observe],{windowsHide:true,stdio:['ignore','pipe','ignore'],
      env:{...process.env,ELM_LAB_LOCAL_SETUP:media,ELM_LAB_NEW_TMP:tmp}});
  let output='', start;
  const observed = new Promise((resolve,reject)=>{
    watcher.once('error',reject);
    watcher.once('close',code=>resolve(code===0));
  });
  watcher.stdout.setEncoding('utf8');
  watcher.stdout.on('data',data=>{
    output+=data;
    if (start || !/^armed\r?\n/.test(output)) return;
    start=(async()=>{
      // UTC aligns with PowerShell StartTime and the Inno log. Relative
      // monotonic milliseconds isolate the observer's own full-file read.
      // verifiedReceived is a stdout observation, not a CPU or OS trace.
      const started=process.hrtime.bigint();
      const times=n.launchTiming={};
      const mark=step=>{times[step]={at:Date.now(),elapsedMs:Number((process.hrtime.bigint()-started)/1000000n)};};
      mark('armedReceived');
      verifyScope();
      mark('digestStart');
      check(await digest(media)===cfg.sha256,'media-changed');
      mark('digestEnd');
      // The installed application can outlive the Node observer. Its process
      // temp files belong to the disposable guest, not the observer's scratch.
      Object.assign(process.env,{TEMP:tmp,TMP:tmp,TMPDIR:tmp});
      stage('native-handoff');
      mark('launcherCalled');
      n.launcherStarted=await openWindowsUpdate(media,cfg.sha256,{
        onOpening:()=>{mark('verifiedReceived');n.launcherVerified=true;save();},
        onWaiting:()=>mark('waitingHint')
      });
      mark('launcherReturned');
      save();
    })().catch(()=>{n.launcherError=true;save();});
  });
  check(await observed,'native-observer');
  await start;
  const lines=output.trim().split(/\r?\n/);
  check(lines.length===2 && lines[0]==='armed','native-observer-output');
  Object.assign(n,JSON.parse(lines[1]));
  save();
  check(n.launcherVerified && n.launcherStarted && !n.launcherError && n.exactSetupCommand,'native-launcher');
  passed('nativeLauncher');
  check(!n.timedOut && n.exitCode===0 && n.profileClean && n.protocolVerified,'native-installer');
  verifyScope();
  verifyApp(target);
  passed('targetVerified');
  check(n.processObserved && n.priorFiles===0 && n.priorEditors===0,'native-process');
  n.titleWitness=windowWitness(tmp,target,text(join(access,'account.html')));
  save();
  check(verifiedWindow(n,target),'native-account-window');
  passed('installerTitleSignal');
  passed('installerRelaunch');
  result.passed=true;
  stage('complete');
}

async function exercise() {
  stage('scope');
  verifyScope();windows('before-base');
  if (cfg.inventoryReferences!==undefined) {
    check(!cfg.nativeRelaunch && !cfg.measureStartup && base==='2.7.65' && target==='2.8.0' &&
      cfg.sha256==='0c139ef6004d34c2df9affaac9cadc1b20991065f2b38ed2b99541c3eb673e82' &&
      cfg.inventoryReferences && Object.keys(cfg.inventoryReferences).sort().join(',')==='after,before','inventory-mode');
    inventoryReferences={before:inventoryReference(base,cfg.inventoryReferences.before),
      after:inventoryReference(target,cfg.inventoryReferences.after)};
    result.releaseEligible=false;
    result.inventory={strict:'pending',observation:'pending',before:{},after:{}};
    save();
  }
  if (cfg.syntheticAccount!==undefined) {
    check(cfg.syntheticAccount===true && !cfg.nativeRelaunch && !cfg.measureStartup && requiresReview(target),'account-mode');
    result.accountScenario='loopback-fixture';
  }
  const expiry=cfg.labCore?.mode==='expiry';
  if (expiry) check(inventoryReferences,'expiry-requires-inventory');
  if (cfg.labCore!==undefined) {
    check(cfg.syntheticAccount===true && !cfg.nativeRelaunch && !cfg.measureStartup &&
      base==='2.7.65' && target==='2.8.0' &&
      cfg.sha256==='0c139ef6004d34c2df9affaac9cadc1b20991065f2b38ed2b99541c3eb673e82' &&
      require('node:util').isDeepStrictEqual(cfg.labCore,require('./windows-update-lab-isolation.cjs').identity(cfg.labCore.mode)),
      'invalid-development-core');
    result.mode='development-component-only';
    result.releaseEligible=false;
    result.liveBilling=false;
    result.labCore=cfg.labCore;
  }
  result.installerSha256 = await digest(media);
  check(result.installerSha256===cfg.sha256,'lab-media-hash');
  verifyApp(base);
  const lease = require(join(access,'lease.cjs'));
  const {compare} = require(join(access,'updates.cjs'));
  check(compare(target,base)>0,'not-forward');
  const production = json(join(access,'deployment.json'));
  result.sourceDigests = cfg.source;
  result.baseSourceDigests = cfg.baseAccess || cfg.source;
  result.protocol = 'quoted-exe --open-url -- quoted-uri';
  passed('baseVerified');
  if (cfg.nativeRelaunch===true) return nativeRelaunch();
  const agent = json(join(access,'agents.json')).find(a=>a.id===codex);
  const audio = json(join(access,'codex-audio.json'));
  const pin = agent.version;
  const offer = {file:filename,version:target,path:'/download?platform=windows',sha256:cfg.sha256,
    bytes:fs.statSync(media).size,signatureStatus:'unsigned'};
  for(const d of [join(home,'Documents/sample/work'),join(home,'Downloads'),env.LOCALAPPDATA,env.APPDATA,
      extensions,probe,join(profile,'User')]) fs.mkdirSync(d,{recursive:true});
  fs.writeFileSync(sample,'# QA draft\n\nSaved text.\n',{flag:'wx'});
  write(join(profile,'User/settings.json'),{
    'workbench.startupEditor':'newUntitledFile','window.restoreWindows':'all','workbench.tips.enabled':false,
    'editor.fontSize':17,'files.autoSave':'off','telemetry.telemetryLevel':'off','extensions.autoCheckUpdates':false,'extensions.autoUpdate':false
  });
  write(join(probe,'package.json'),{name:'update-observer',publisher:'lab-only',version:'1.0.0',
    engines:{vscode:'^1.101.0'},activationEvents:['onStartupFinished'],main:'./probe.cjs'});
  fs.copyFileSync(join(__dirname,'windows-update-lab-probe.cjs'),join(probe,'probe.cjs'));
  for(const [id,version,hash,platform] of [[codex,pin,agent.windows,'@win32-x64'],[voice,audio.version,audio.sha256,'']]){
    const vsix=join(assets,id+'-'+version+platform+'.vsix');
    check(await digest(vsix)===hash,'agent-pin');
    const folder=join(profile,'agent-cache',id);
    fs.mkdirSync(folder,{recursive:true});fs.copyFileSync(vsix,join(folder,id+'.vsix'),fs.constants.COPYFILE_EXCL);
  }
  const lab=await startLab({media,offer,leaseExpiry:lease.leaseExpiry,installedKey:production.publicKey,
    synthetic:cfg.syntheticAccount===true,accountOutage:cfg.labCore?.mode==='retry',expireAfter:expiry});
  result.provider=lab.stats;
  try {
    const measure=cfg.measureStartup===true;
    write(join(root,'lab.json'),{base,offer,pin,runId:cfg.runId,origin:lab.deployment.origin,measureStartup:measure,
      ...(lab.account?{syntheticAccount:true}:{}),...(cfg.labCore?{labCore:cfg.labCore}:{})});
    async function restarts(phase,version) {
      if (!measure) return;
      result.supplementalStartup=true;
      const expected=registryEvidence(pin,audio.version);
      for (let n=1;n<=repetitions;n++) {
        await launch(phase,version,lab.deployment,lab.stats,n);
        check(JSON.stringify(registryEvidence(pin,audio.version))===JSON.stringify(expected),'agent-reinstalled');
      }
      // Only after the last timed launch, from the original installation.
      configurationSha256[phase]={
        deployment:await digest(join(access,'deployment.json')),
        desktopService:await digest(join(original,'extensions/editorlm/desktop-service.json'))
      };
      save();
    }
    await launch('before',base,lab.deployment,lab.stats,0,lab.account);
    result.agentBefore=registryEvidence(pin,audio.version);
    await restarts('before',base);
    stage('independent-local-install');
    const t = Date.now();
    result.installStartedAt=t;
    check(await digest(media)===cfg.sha256 && path.relative(media,downloaded) !== '','lab-source');
    windows('before-install');
    result.installMs=Date.now()-t;
    check(fs.existsSync(setup) && fs.statSync(setup).size>0,'missing-install-log');
    passed('fullInstall');
    windows('after-install');
    verifyApp(target);
    check(json(join(access,'deployment.json')).publicKey===production.publicKey,'changed-issuer');
    passed('targetVerified');
    if (cfg.labCore) {
      // Hash the original 2.8.0 descriptors in place. Neither file is copied
      // into the test core, interpreted, logged or returned to the controller.
      result.descriptorHashes={};
      result.descriptorLfHashes={};
      for (const name of ['desktop-service.json','desktop-ocr.json']) {
        const file=join(original,'extensions/editorlm',name);
        check(fs.lstatSync(file).isFile() && !path.relative(real(file),file),'invalid-base-descriptor');
        check(fs.statSync(file).size<=65536,'oversize-base-descriptor');
        const bytes=fs.readFileSync(file);
        result.descriptorHashes[name]=sha(bytes);
        result.descriptorLfHashes[name]=sha(bytes.toString('utf8').replace(/\r\n/g,'\n'));
      }
      save();
    }
    if (expiry) {
      stage('waiting-for-token-expiry');
      const p=lab.stats.expiry;
      check(p.seconds===360 && Number.isSafeInteger(p.firstLeaseAt) && p.firstLeaseAt<=Date.now() &&
        p.firstLeaseAt+360000<p.leaseEndsAt && !p.denied && !p.unavailable,'expiry-not-issued');
      // A normal redeem and the signed 30-minute lease are already on disk.
      // Do not read or modify that profile, its tokens, the clock or the gate.
      const until=p.firstLeaseAt+360000;
      while (Date.now()<=until) {verifyScope();await wait(1000);}
      check(Date.now()+330000<p.leaseEndsAt-60000,'expiry-lease-too-short');
    }
    await launch('after',target,lab.deployment,lab.stats,0,lab.account);
    await restarts('after',target);
    windows('after-reopen');
    result.agentAfter=registryEvidence(pin,audio.version);
    check(JSON.stringify(result.agentBefore)===JSON.stringify(result.agentAfter),'agent-reinstalled');
    passed('agentReused');
    check(lab.stats.redemptions===1 && lab.stats.challenges===1 && lab.stats.downloads===3 &&
      await digest(media)===cfg.sha256 && /^ZoneId=3\s*$/mi.test(text(downloaded+':Zone.Identifier')),'source-state');
    if (expiry) {
      stage('inspect-expired-token');
      const observed=require('./windows-update-lab-isolation.cjs')
        .expiryObservation(result,require('./windows-update-lab-readiness.cjs'));
      result.expiryObservation=observed;
      result.windowRestore=observed.pairVisible?'observed':'unverified';
      result.previewRestore=observed.previewVisible?'observed':'unverified';
      if (observed.inventoryExact) result.inventory.strict='passed';
      save();
      check(observed.savedOnDisk && observed.modelRestored && observed.pairVisible && observed.sourceVisible &&
        observed.previewVisible && result.runs.every(r=>r.panesVisible),'automatic-restore');
      check(observed.comparisonPassed,'expiry-sidebar-or-focus');
      check(observed.inventoryExact,'installed-component-extra');
      // This passive observation intentionally never performs the regular
      // update check, explicit open or live review. It cannot pass those gates.
      check(false,'expiry-observation-only');
    }
    // Finish the independent registry and protocol checks even when a
    // background tab fails the restore requirement. Never pass that run.
    const after=result.runs[1].events;
    check(result.runs.every(r=>r.panesVisible) && result.windowRestore==='observed' &&
      result.previewRestore==='observed' && after.some(e=>e.event==='restored-content') &&
      !after.some(e=>e.event==='sample-saved'),'automatic-restore');
    if (requiresReview(target)) check(stableReview(result.runs[1]),'sidebar-restore-unverified');
    if (cfg.syntheticAccount) check(verifiedAccount(lab.stats,result.runs),'account-fixture-unverified');
    if (cfg.labCore) {
      check(require('./windows-update-lab-isolation.cjs').verifyCorePhase(cfg.labCore,result,
        require('./windows-update-lab-readiness.cjs')),'development-core-unverified');
      passed('developmentCore');
    } else check(lab.stats.syntheticAccount?.outage===undefined,'unexpected-lab-outage');
    passed('automaticRestore');
  } finally {await lab.close();}
  if (inventoryReferences) {
    const {before,after}=result.inventory;
    for (const [phase,rows] of [['before',before],['after',after]]) {
      check(rows.installed && rows.installedRecheck &&
        (phase==='after' && cfg.labCore || rows.copy && rows.copyRecheck),'inventory-incomplete');
    }
    // A known prior icon can yield isolated UI evidence only. Never pass an
    // installation containing a single unexpected file even if UI checks pass.
    check(result.checks.automaticRestore && result.runs.every(r=>r.componentObservation?.unchanged),'inventory-incomplete');
    result.inventory.observation='passed-local-only';
    if (result.inventory.strict==='failed') {
      stage('assert-inventory');
      check(false,'installed-component-extra');
    }
    result.inventory.strict='passed';
  }
  result.passed=true;
  stage('complete');
}
exercise().catch(error=>{
  const knownCodes=['ENOENT','EACCES','EPERM','EBUSY','ENOSPC','ETIMEDOUT','ECONNREFUSED','ECONNRESET','EEXIST','ENOTDIR'];
  const types=['SyntaxError','RangeError','TypeError','ReferenceError','AssertionError'];
  const category=knownCodes.includes(error?.code)?error.code:types.includes(error?.name)?error.name:'lab-exception';
  result.failure=error?.labError || category;
  if (result.inventory?.observation==='pending') result.inventory.observation='failed';
  save();
  console.error('Isolated update failed at '+result.stage+' ('+result.failure+')');
  process.exitCode=1;
});
