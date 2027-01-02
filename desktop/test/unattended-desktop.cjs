'use strict';

// Two independent QA receipts. This is never promotion evidence. Secret-bearing
// VM operations belong to the PowerShell owner and do not run in Node.
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { forwardVersion } = require('./forward-version.cjs');
const { verifyRegistration } = require('./offline-update-contract.cjs');
const { verifiedWindow } = require('./windows-update-lab-native.cjs');
const { visiblePair,requiresReview,stableReview } = require('./windows-update-lab-readiness.cjs');
const root = path.resolve(__dirname, '../..');
const hex = /^[a-f0-9]{64}$/;
const revisionPattern = /^[a-f0-9]{40}$/;
const schema = 'editorlm.qa.unattended.v1';
const localLabel = 'desktop-qa-local';
const proofName = 'registration-contract.json';
const summaryFile = 'unattended-desktop.json';
const untested = {
  windowsPrompt: 'not-run', liveRegistration: 'not-run', liveUpdate: 'not-run',
  windowRestore:'not-run', previewRestore:'not-run', workspaceTrust:'not-run', recovery:'not-run',
  visibleEditor:'not-run', codexSignInView:'not-run', codexSignIn:'not-run', installedProtocol:'not-run', onlineDownload:'not-run', publisherApproval:'not-applicable',
};

class LabError extends Error {}
function must(ok, code) { if (!ok) throw new LabError(code); }

// Every descent starts at a previously checked directory. Do not resolve
// unknown junctions, follow symlinks, or accept a filename from a receipt.
function child(dir, name, folder = false) {
  must(/^[a-z\d][a-z\d@._-]*$/i.test(name), 'invalid-input-name');
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file);
  must(folder ? stat.isDirectory() : stat.isFile(), 'invalid-input-type');
  return file;
}
function json(file) {
  must(fs.statSync(file).size <= 256 * 1024, 'oversized-record');
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function sha(file) {
  const fd = fs.openSync(file, 'r');
  const hash = createHash('sha256'), block = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, block, 0, block.length, null))) hash.update(block.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
function pinned(file, size, digest) {
  must(Number.isSafeInteger(size) && size > 0 && fs.statSync(file).size === size &&
    hex.test(digest) && sha(file) === digest, 'content-mismatch');
}
function one(dir, filter, code) {
  const names = fs.readdirSync(dir).filter(filter);
  must(names.length === 1, names.length ? 'ambiguous-' + code : 'missing-' + code);
  return names[0];
}
function git(args) {
  return execFileSync('git', args, {cwd:root, encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','pipe']});
}
function allowedChange(file) {
  return file === 'Docs/Implementation_Plans/Desktop_Package_Upgrade_Checks_HE.md' ||
    /^scripts\/(?:Test-DesktopUnattended\.ps1|test-desktop-registration(?:-qa(?:\.test)?)?\.cjs)$/.test(file) ||
    /^desktop\/test\/(?:unattended-desktop|offline-update-contract|windows-update-lab(?:-(?:provider|main|probe|isolation|readiness|native|startup))?)(?:\.test)?\.cjs$/.test(file) ||
    file === 'scripts/test-desktop-registration-form.cjs' || file === 'scripts/test-desktop-registration-form.py' ||
    file === 'desktop/test/windows-isolated-update.ps1' || file === 'desktop/test/Windows-UpdateLabGuest.ps1' || file === 'scripts/test-desktop-registration-qa-wsl.py';
}
function verifySource(source, revision, run = git, requireClean = true) {
  must(revisionPattern.test(source) && revisionPattern.test(revision), 'invalid-revision');
  must(run(['rev-parse','HEAD']).trim() === revision &&
    run(['merge-base', source, revision]).trim() === source, 'source-history-mismatch');
  const files = run(['diff','--name-only','--no-renames','-z',source,revision,'--']);
  const local = run(['diff','--name-only','--no-renames','-z','--cached',revision,'--']) +
    run(['diff','--name-only','--no-renames','-z','--']) + run(['ls-files','--others','--exclude-standard','-z']);
  must((files + local).split('\0').filter(Boolean).every(allowedChange), 'product-change');
  must(!requireClean || !local, 'uncommitted-tests');
}
function release(dir, version, includeReceipt = false) {
  const name = one(dir, n => n.startsWith(version + '-'), 'candidate');
  const candidate = child(dir, name, true), receipts = child(candidate, 'receipts', true);
  const proofFile = child(receipts, one(receipts, n => /^release-verified-[\w-]+\.json$/.test(n), 'release-proof'));
  const proof = json(proofFile);
  const source = proof.source, exe = 'EditorLM-Setup-' + version + '.exe';
  must(revisionPattern.test(source) && name === version + '-' + source.slice(0,8) && proof.version === version &&
    proof.status === 'completed' && proof.conclusion === 'success', 'invalid-release-proof');
  const github = child(receipts, 'windows-github-storage-receipt.json');
  const azure = child(receipts, 'windows-azure-candidate-receipt.json');
  must(sha(github) === proof.windows.ghReceiptSha256 && sha(azure) === proof.windows.receipt.sha256, 'receipt-changed');
  const a = json(azure), g = json(github);
  must([a,g].every(r => r.version === version && r.platform === 'windows' && r.sourceCommit === source) &&
    g.container === 'desktop-internal-builds' && g.prefix === version + '/windows/' + source, 'wrong-build');
  const record = a.artifacts[exe], clean = proof.cleanWindows;
  must([g,proof.windows].every(r => r.artifacts[exe].sha256 === record.sha256 && r.artifacts[exe].bytes === record.bytes) &&
    clean.success === true && clean.locked === true && clean.version === version &&
    clean.checksum.toLowerCase() === record.sha256 && proof.localWindowsSha256 === record.sha256, 'installer-receipt-mismatch');
  pinned(child(child(candidate, 'windows', true), exe), record.bytes, record.sha256);
  // Each version has its own VSIX. Pair only native platforms of THE SAME build.
  must(a.vsixSha256 === proof.windows.vsixSha256 && a.vsixSha256 === proof.macos.vsixSha256, 'vsix-receipt-mismatch');
  pinned(child(child(candidate, 'shared', true), 'editorlm-' + version + '.vsix'), proof.vsixBytes, a.vsixSha256);
  return {version, source, bytes:record.bytes, sha256:record.sha256, vsixSha256:a.vsixSha256,
    ...(includeReceipt && {buildReceipt:{sha256:sha(proofFile),run:proof.run,certificate:proof.embeddedPECerTable??null}})};
}
// Owner-approved release order (2027-01-01). QA only. This neither reserves
// a build in storage nor changes the same-source, private +60000 check below.
const {nextRelease,directUpgrade,privateTarget} = require('./registration-versions.cjs');
function validatePair(before,after,previous,run=git) {
  must([before,after].every(x=>revisionPattern.test(x.source) && hex.test(x.vsixSha256) &&
    hex.test(x.sha256)) && before.sha256!==after.sha256 && before.vsixSha256!==after.vsixSha256,'mixed-builds');
  const ordinary=/^(\d+\.\d+)\.(0|[1-9]\d{0,3})$/;
  const match=ordinary.exec(before.version);
  must(match && Number(match[2])<=5535,'invalid-base');
  if (!previous) {
    must(before.source===after.source && after.version===privateTarget(before.version),'wrong-forward-pair');
    return;
  }
  const successor = nextRelease(before.version);
  must(previous===before.version && before.source!==after.source &&
    (after.version===successor || directUpgrade(previous,after.version)),'wrong-release-pair');
  must(run(['merge-base',before.source,after.source]).trim()===before.source, 'unrelated-base');
  for (const {source,version} of [before,after]) {
    const pkg=JSON.parse(run(['show',source+':package.json']));
    const lock=JSON.parse(run(['show',source+':package-lock.json']));
    must(pkg.version===version && pkg.name==='editorlm' && lock.version===version &&
      lock.packages?.['']?.version===version,'source-version-mismatch');
  }
  // This exercise specifically proves reuse of the two pinned agent inputs.
  // A deliberate agent upgrade needs a separate fixture with both catalogs.
  must(!run(['diff','--name-only',before.source,after.source,'--','desktop/access/agents.json',
    'desktop/access/codex-audio.json']).trim(),'agent-change-needs-fixture');
}
function accessPins(source,run=git) {
  must(revisionPattern.test(source),'invalid-revision');
  const files=run(['ls-tree','--name-only','-z',source+':desktop/access']).split('\0');
  const names=files.filter(n=>/^[a-z0-9.-]+\.(js|cjs|html|json|css)$/.test(n));
  must(['gate.cjs','updates.cjs','session-broker.cjs'].every(n=>names.includes(n)),'incomplete-source');
  return Object.fromEntries(names.map(n=>{
    const b=run(['show',source+':desktop/access/'+n]).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
    return [n,createHash('sha256').update(b).digest('hex')];
  }));
}
function bundle(development, revision, requireClean, previous) {
  const pkg = json(path.join(root,'package.json')), current = pkg.version;
  const forward = forwardVersion(pkg, json(path.join(root,'package-lock.json')));
  must(!previous || /^\d+\.\d+\.\d{1,4}$/.test(previous),'invalid-previous');
  const base=previous||current, target=previous?current:forward;
  const dir = child(development,'Candidates',true);
  const before = release(dir,base), after = release(dir,target);
  validatePair(before,after,previous);
  verifySource(after.source, revision, git, requireClean);
  const inputs = child(development,'AgentTestInputs',true);
  const agents = one(inputs, n => n.startsWith(current + '-') && /^[a-f0-9]{8}$/.test(n.slice(current.length+1)), 'agent-input');
  const folder = child(inputs,agents,true);
  const catalog = path.join(root,'desktop/access');
  const codex = json(path.join(catalog,'agents.json')).find(r => r.id === 'openai.chatgpt');
  const audio = json(path.join(catalog,'codex-audio.json'));
  must(audio.id === 'openai.codex-audio' &&
    sha(child(folder, codex.id + '-' + codex.version + '@win32-x64.vsix')) === codex.windows &&
    sha(child(folder, audio.id + '-' + audio.version + '.vsix')) === audio.sha256, 'agent-mismatch');
  return {before, after, agents, ...(previous?{previous,baseAccess:accessPins(before.source)}:{})};
}

function registrationEvidence(dir, revision) {
  const file = child(dir,'registration-evidence.json');
  const r = json(file);
  const runId = path.basename(path.dirname(dir)) + '/' + path.basename(dir);
  must(r.runId === runId && r.cleanSource === true && r.result === 'passed' && r.revision === revision && r.localAuthChecks === 4 &&
    Number.isSafeInteger(r.serviceTests) && r.serviceTests > 0 && r.localMail === true &&
    r.httpForms === true && r.browserUi === false && r.nativeCallbackDispatch === false &&
    r.realWindowsInstaller === false && r.disposableDatabaseRemoved === true &&
    r.trialMonths === 1 && r.trialAssignments === 1 && r.initialCredits === r.repeatedLoginCredits &&
    r.initialCredits === 200, 'incomplete-registration-evidence');
  // Rebuild the handoff from the recorded cases and observed responses, just
  // as the local service runner did. A list of success flags is insufficient.
  const { proof } = require('../../scripts/test-desktop-registration-qa.cjs');
  let observedContract;
  try {
    must(r.localAuthChecks === r.authCases.length && r.serviceTests === r.serviceCases.length &&
      r.creditSource === 'synthetic-desktop-policy' && r.liveOfferVerified === false &&
      r.syntheticRangeResume === true && r.dependencyPreparation === false, 'incomplete-registration-evidence');
    observedContract = proof(revision, {revision:r.revision, stage:'complete', reset:r.disposableDatabaseRemoved,
      auth:r.authCases, service:r.serviceCases, observed:r.observed});
  } catch { throw new LabError('incomplete-registration-evidence'); }
  must(isDeepStrictEqual(observedContract,json(child(dir,proofName))), 'registration-proof-mismatch');
  return file;
}
function registration(report, revision, mode) {
  const proof = path.join(report, proofName);
  must(!fs.existsSync(proof) && !fs.existsSync(path.join(report, 'registration-evidence.json')), 'no-external-proofs');
  const script = path.join(root,'scripts/test-desktop-registration-qa.cjs');
  if (!fs.existsSync(script)) return {state:'blocked', missing:['registration-test']};
  // Only consume the dedicated, sanitized receipts. No server logs, process
  // environment or service user identifiers belong in the operator's log.
  const result = spawnSync(process.execPath,[script,...(mode === 'check' ? ['--check'] : [])],
    {cwd:root,windowsHide:true,stdio:'ignore'});
  const pre = json(child(report,'registration-preflight.json'));
  must(pre.schema === 'editorlm.qa.desktop.registration.preflight.v1' && Array.isArray(pre.missing), 'invalid-preflight');
  if (result.status === 2 && pre.ready === false && pre.missing.length) {
    const names = pre.missing.map(s => /^EDITORLM_TEST_[A-Z_]{2,45}$/.test(s) ? s : 'runtime-dependency');
    return {state:'blocked', missing:[...new Set(names)]};
  }
  must(result.status === 0 && pre.ready === true && !pre.missing.length, 'registration-failure');
  if (mode === 'check') {
    must(!fs.existsSync(proof), 'unexpected-proof');
    return {state:'ready'};
  }
  const digest = sha(child(report, proofName));
  must(verifyRegistration(proof,digest,revision).state === 'verified-independent','invalid-registration');
  return {state:'passed', sha256:digest, evidenceSha256:sha(registrationEvidence(report,revision))};
}
function verifiedBundle(revision, mode, requested, previous) {
  const local = path.resolve(process.env.LOCALAPPDATA);
  const development = child(child(local,'EditorLM',true), 'Development', true);
  must(!requested || requested === development, 'invalid-lab-root');
  return bundle(development,revision,mode !== 'check',previous);
}
function prepare(report, mode, revision, development, previous) {
  must(['check','offline','relaunch'].includes(mode) && revisionPattern.test(revision), 'invalid-mode');
  const out = {schema, mode, revision, runId:path.basename(path.dirname(report)) + '/' + path.basename(report), artifacts:'not-run', registration:{state:'not-run'}};
  try {
    out.cleanSource = git(['--no-optional-locks','status','--porcelain=v1','--untracked-files=all','-z']) === '';
    must(out.cleanSource || mode === 'check', 'uncommitted-tests');
    out.inputs = verifiedBundle(revision,mode,development,previous);
    out.artifacts = 'passed';
  } catch (error) {
    const reason = error instanceof LabError ? error.message : error.code === 'ENOENT' ? 'missing-input' : 'invalid-artifacts';
    out.artifacts = reason.startsWith('missing-') ? 'blocked' : 'failed';
    out.reason = reason;
  }
  if (out.artifacts !== 'failed' && mode!=='relaunch') {
    try { out.registration = registration(report,revision,mode); }
    catch { out.registration = {state:'failed'}; }
  }
  return out;
}
const gateSteps = ['baseVerified','browserCallback','editorReady','cancel','corruptionRejected',
  'verifiedDownload','deferred','saved','handoffStopped','gateQuit'];
const installSteps = ['fullInstall','targetVerified','reopened','savedContentAfterExplicitOpen','agentReused','automaticRestore'];

function verifyJourney(runs, lab, target) {
  const [first,last]=runs;
  function event(run,name) {
    const found=run.events.filter(e=>e.event===name);
    must(found.length===1,'missing-or-duplicate-'+name);
    return found[0];
  }
  function ordered(run,...names) {
    const items=names.map(name=>event(run,name));
    must(items.every((item,i)=>i===0 || run.events.indexOf(item)>run.events.indexOf(items[i-1])),'event-order');
  }
  const transfer=lab.transfer;
  const accepted=event(first,'lab-transfer-accepted'),quit=event(first,'gate-quit');
  must(transfer && transfer.mediaSha256===target.sha256 && transfer.downloadSha256===target.sha256 &&
    transfer.bytes===target.bytes && transfer.zone===3 && transfer.downloadLaunched===false &&
    [transfer.acceptedAt,accepted.at,quit.at,first.closedAt,lab.installStartedAt].every((v,i,all)=>
      Number.isSafeInteger(v) && v>0 && (i===0 || v>=all[i-1])),'unproven-supervisor-handoff');
  ordered(first,'dirty-markdown-with-preview','tabs-at-measurement','pane-geometry','dirty-tab-counts',
    'verified-cancel','verified-bad','fixture-later','verified-later','fixture-save','edit-on-disk','inert-handoff','verified-stopped','request-retry',
    'fixture-retry','lab-transfer-accepted','observed-quit-request','observed-window-closed','gate-quit');
  // The extension's save notification and the main process's direct file
  // check arrive independently. Both must precede the first retry.
  ordered(first,'fixture-save','sample-saved','verified-stopped');
  event(first,'dirty-preview-rendered');
  ordered(last,'restored-preview-rendered','tabs-at-measurement','pane-geometry','tabs-before-explicit-open','restored-source','restored-preview',
    'restored-content','explicit-open','verified-saved-document','observed-quit-request','observed-window-closed');
  must(!runs.some(run=>run.events.some(e=>e.event==='error' || e.event.startsWith('probe-error-'))) &&
    !last.events.some(e=>['source-open','preview-open'].includes(e.event)),'unexpected-window-loss-or-open');
  must(!last.events.some(e=>e.event==='sample-saved') && lab.windowRestore==='observed' &&
    lab.previewRestore==='observed','unexpected-second-save-or-restore');
  if (requiresReview(target.version)) must(stableReview(last),'sidebar-restore-unverified');
  for(const [run,name] of [[first,'dirty-tab-counts'],[last,'tabs-before-explicit-open']]) {
    const tabs=event(run,name);
    const seen=event(run,'tabs-at-measurement'),panes=event(run,'pane-geometry').panes;
    must(run.windowKind==='no-workspace' && run.panesVisible===true && visiblePair(tabs,panes) &&
      visiblePair(seen,panes) && isDeepStrictEqual(seen.groups,tabs.groups),'wrong-pane-state');
    event(run,'profile-settings');
    const rendering=event(run,run===first?'dirty-preview-rendered':'restored-preview-rendered');
    must(rendering.width>0 && rendering.height>0,'preview-not-visible');
    for (const label of ['reload-sample','codex-reload-sample']) {
      must(run.events.some(e=>e.event===label && Number.isInteger(e.samples) && e.samples>=1 &&
        typeof e.seen==='boolean'),'missing-reload-observation');
    }
  }
}
// The guest adapter verifies the copied evidence in transit. Independently
// bind the probe to this checkout and to the two observed app executions.
function verifyTransfer(target, stats, before) {
  const {corruption:bad, verifiedStream:good} = stats;
  must([bad,good].every(item => item?.complete === true && item.bytes === target.bytes) &&
    hex.test(bad.sha256) && bad.sha256 !== target.sha256 && good.sha256 === target.sha256 &&
    before.events.some(e => e.event === 'checksum-rejected' && e.bytes === target.bytes &&
      e.expectedSha256 === target.sha256), 'checksum-not-demonstrated');
}
function currentPins() {
  const access = path.join(root,'desktop/access');
  const digests = {};
  for (const name of fs.readdirSync(access).filter(n => /\.(?:js|cjs|html|json|css)$/.test(n))) {
    const text = fs.readFileSync(child(access,name),'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
    digests[name] = createHash('sha256').update(text).digest('hex');
  }
  return digests;
}
function labTimings(host, guest, lab) {
  const access=path.join(root,'desktop/access'),digests=currentPins();
  must(lab.runId === host.runId && guest.runId === host.runId && lab.installerSha256 === host.inputs.after.sha256 &&
    lab.passed === true && lab.stage === 'complete' && lab.revision === host.revision &&
    lab.handoff === 'isolated-supervisor' && lab.installSource === 'independent-local-media' &&
    lab.confirmation === 'application-test-double' && lab.registration === 'loopback-test-double' &&
    lab.relaunch === 'explicit-copy' && lab.urlDelivery === 'second-instance' &&
    lab.protocolRegistration === 'validated-inert-copy' && lab.protocol === 'quoted-exe --open-url -- quoted-uri' &&
    isDeepStrictEqual(lab.protocolChecks,['before-base','before-install','after-install','after-reopen']) &&
    isDeepStrictEqual(lab.sourceDigests,digests) && isDeepStrictEqual(guest.details?.sourceDigests,digests) &&
    isDeepStrictEqual(lab.baseSourceDigests,host.inputs.baseAccess || digests) &&
    isDeepStrictEqual(guest.details,lab), 'wrong-guest-probe');
  const stats = lab.provider;
  if (host.labCore) {
    must(host.accountScenario==='loopback-fixture' && isDeepStrictEqual(host.labCore,guest.labCore) &&
      require('./windows-update-lab-isolation.cjs').verifyCorePhase(host.labCore,lab,require('./windows-update-lab-readiness.cjs')),
      'development-core-unverified');
  } else must(guest.labCore===undefined && lab.labCore===undefined && lab.coreProof===undefined &&
      stats.syntheticAccount?.outage===undefined,'unexpected-core-experiment');
  if (host.accountScenario==='loopback-fixture') {
    must(guest.accountScenario===host.accountScenario && lab.accountScenario===host.accountScenario &&
      lab.supplementalStartup===undefined && requiresReview(host.inputs.after.version) &&
      require('./windows-update-lab-provider.cjs').verifiedAccount(stats,lab.runs),'account-fixture-unverified');
  } else must(host.accountScenario===undefined && guest.accountScenario===undefined && lab.accountScenario===undefined &&
      stats.syntheticAccount===undefined,'unexpected-account-fixture');
  must(stats.fixtureRejectedByInstalledKey === true && stats.browserReturns === 1 && stats.redemptions === 1 &&
    stats.challenges === 1 && stats.grants === 3 && stats.downloads === 3 && stats.disconnections === 1, 'provider-mismatch');
  must(lab.runs?.length === 2 && Number.isSafeInteger(lab.installMs) && lab.installMs > 0, 'missing-guest-runs');
  must(installed(lab.installation) && lab.installation.elapsedMs <= lab.installMs, 'installation-not-confirmed');
  verifyTransfer(host.inputs.after,stats,lab.runs[0]);
  verifyJourney(lab.runs,lab,host.inputs.after);
  const catalog = json(child(access, 'agents.json')).find(item => item.id === 'openai.chatgpt');
  const voice = json(child(access,'codex-audio.json'));
  must(isDeepStrictEqual(lab.agentBefore, lab.agentAfter) &&
    Object.keys(lab.agentBefore || {}).length === 2 && [catalog,voice].every(a => {
      const item = lab.agentBefore[a.id];
      return item?.version === a.version && hex.test(item.manifest) &&
        /^\d+$/.test(item.created) && /^\d+$/.test(item.inode);
    }), 'unverified-agent-reuse');
  const timings = {separateInstaller:lab.installation.elapsedMs, separateInstallerWithChecks:lab.installMs};
  for (const [i, phase] of ['before','after'].entries()) {
    const run = lab.runs[i];
    const seen = (event,status) => run.events.some(e => e.event === event && (!status || e.status === status));
    must(run.phase === phase && run.version === host.inputs[phase].version && run.exitCode === 0 &&
      Number.isSafeInteger(run.startup?.ready) && run.startup.ready > 0 && run.startup.core > 0 && !run.startup.failed &&
      seen('/ready',200) && seen('/workspace-ready',200) && seen('active-core-agent'), 'missing-guest-ready');
    const requested = run.events.findIndex(e => e.event === 'present-request');
    const visible = run.events.findIndex(e => e.event === 'editor-visible');
    const usable = run.events.findIndex(e => e.event === 'editor-usable' && e.extensionId === 'openai.chatgpt' &&
      e.assistant === true && e.activeFrame === true && e.unobscured === true && e.login === true &&
      Number.isFinite(e.width) && e.width > 0 && Number.isFinite(e.height) && e.height > 0);
    const requests = run.events.filter(e => e.event === 'protocol-registration-isolated');
    must(requests.length === 1 && requests[0].exactArguments === true, 'unverified-protocol-isolation');
    must(requested >= 0 && visible > requested && usable > visible, 'chat-not-observed');
    must(!run.events.some(e => /^(?:recovery$|error$|\/workspace-(?:trust|consent|failed|agent-recovery)$|probe-error-)/.test(e.event)),
      'intervention-or-error');
    if (i === 0) {
      const progress = (n,p) => run.events.some(e => e.event === 'progress' && e.number === n && e.phase === p);
      must(['qa-browser-return','dirty-markdown-with-preview','verified-cancel','verified-bad','fixture-later',
        'verified-later','fixture-save','verified-stopped'].every(e => seen(e)) &&
        run.events.some(e => e.event === 'callback-child-exit' && e.ok === true) &&
        run.events.filter(e => e.event === 'inert-handoff').length === 1 &&
        progress(1,'downloading') && progress(2,'failed') && progress(4,'windowsStopped'), 'incomplete-gate');
    } else must(seen('verified-saved-document') && !run.startup.agentDownload && !run.startup.agentFiles &&
      !run.startup.componentDownload, 'incomplete-reopen');
    timings[phase + 'Ready'] = run.startup.ready;
  }
  return timings;
}
function summarize(host, guestStatus, record, revision, evidence = {}) {
  must(host.schema === schema && revisionPattern.test(revision) && host.revision === revision &&
    /^\d{4}-\d\d-\d\d\/\d{6}-desktop-qa-local-[A-Za-z0-9_-]{6}$/.test(host.runId) &&
    ['check','offline','relaunch'].includes(host.mode), 'wrong-run');
  const offline = host.mode === 'offline';
  const registration = host.registration.state;
  must(['passed','blocked','not-run','failed'].includes(host.artifacts) &&
    ['passed','failed','blocked','not-run','ready'].includes(registration) &&
    ['returned','blocked','not-run','failed','invalid-input'].includes(guestStatus), 'bad-stage');
  const out = {schema, mode:host.mode, revision, runId:host.runId, localOnly:true, releaseEligible:false,
    result:'failed', stages:{installerInputs:host.artifacts, registrationTools:registration === 'passed' ? 'ready' : registration,
      localRegistration:offline ? registration : 'not-run', isolatedGate:'not-run', separateInstaller:'not-run', savedContentAfterExplicitOpen:'not-run', ...untested}};
  if (host.inputs) {
    const {before,after} = host.inputs;
    validatePair(before,after,host.inputs.previous);
    must(!host.inputs.previous || isDeepStrictEqual(host.inputs.baseAccess,accessPins(before.source)),'wrong-base-source');
    Object.assign(out, {productRevision:after.source, baseRevision:before.source, base:before.version, target:after.version,
      baseInstallerSha256:before.sha256, baseVsixSha256:before.vsixSha256, targetVsixSha256:after.vsixSha256, installerSha256:after.sha256});
  }
  if (host.accountScenario!==undefined) {
    must(offline && host.accountScenario==='loopback-fixture','invalid-account-scenario');
    out.accountScenario='loopback-fixture';
    out.liveBilling=false;
    out.stages.syntheticAccount='not-run';
  }
  if (host.labCore) {
    must(offline && host.accountScenario==='loopback-fixture','invalid-core-experiment');
    out.labCore=host.labCore;
    out.releaseEligible=false;
    out.experiment='development-component-only';
    out.stages.developmentCore='not-run';
  }
  if (host.reason) out.reason = host.reason;
  if (host.registration.missing) out.missing = host.registration.missing;
  out.cleanSource = host.cleanSource === true;
  out.stages.guestIdentity = offline && guestStatus === 'returned' ? 'verified' : 'not-run';
  out.stages.guestTools = guestStatus === 'blocked' ? 'blocked' : guestStatus === 'invalid-input' ? 'failed' : 'ready';
  out.stages.guestPrerequisites = offline && guestStatus === 'returned' ? 'verified' : 'not-run';
  try {
    if (host.mode!=='check' && !out.cleanSource) { out.reason = 'uncommitted-tests'; return out; }
    if (host.mode==='relaunch') {
      out.stages.installerRelaunch=out.stages.accountWindow='not-run';
      out.stages.mainWindowTitle=out.stages.accountWindowForeground='not-run';
      if (guestStatus==='blocked' || host.artifacts==='blocked') {out.result='blocked';return out;}
      const r=record, lab=evidence.lab;
      if (guestStatus!=='returned') {
        out.reason='native-run-incomplete';
        if (lab?.runId===host.runId && lab.revision===revision && lab.native?.processObserved===true)
          out.stages.installerRelaunch='process-only';
        return out;
      }
      must(registration==='not-run' && host.artifacts==='passed' && r?.schema==='editorlm.qa.windows.update.v1' &&
        r.result==='passed' && r.runId===host.runId && r.revision===revision &&
        r.base===out.base && r.target===out.target && r.installerSha256===out.installerSha256 &&
        r.localOnly===true && r.liveRegistration===false && r.liveUpdate===false && r.windowsPromptTested===false &&
        r.registrationEvidence==='missing' && lab?.runId===host.runId && lab.revision===revision &&
        lab.installerSha256===out.installerSha256 && lab.passed===true && lab.stage==='complete' &&
        lab.handoff==='installed-openWindowsUpdate' && lab.installSource==='independent-local-media' &&
        lab.registration==='not-run' && lab.relaunch==='installer' && isDeepStrictEqual(r.details,lab) &&
        isDeepStrictEqual(lab.sourceDigests,currentPins()) &&
        isDeepStrictEqual(lab.baseSourceDigests,host.inputs.baseAccess||lab.sourceDigests) &&
        ['baseVerified','nativeLauncher','targetVerified','installerTitleSignal','installerRelaunch'].every(k=>lab.checks[k]===true),
        'invalid-native-evidence');
      const n=lab.native;
      must(verifiedWindow(n,out.target) && r.orderlyShutdown===true &&
        n.exitCode===0 && n.timedOut===false && n.launcherVerified===true && n.launcherStarted===true &&
        n.profileClean===true && n.protocolVerified===true &&
        Number.isSafeInteger(n.exitMs) && n.exitMs>=n.setupMs && n.exitMs<=n.totalMs &&
        [n.setupMs,n.processMs,n.totalMs].every((ms,i,all)=>Number.isSafeInteger(ms) &&
          ms>0 && ms<=600000 && (!i || ms>=all[i-1])),'native-window-not-confirmed');
      out.stages.installerRelaunch='observed';
      out.stages.mainWindowTitle=n.accountWindow?'observed':'not-observed';
      out.stages.accountWindow='detected-by-installer';
      out.stages.guestIdentity=out.stages.guestPrerequisites=out.stages.installedProtocol='verified';
      out.stages.separateInstaller='passed';
      out.labTimingMs={setupStarted:n.setupMs,setupExited:n.exitMs,editorProcess:n.processMs,
        accountWindow:n.titleWitness.detectedAt-n.armedAt,afterEditorStart:n.titleWitness.detectedAt-n.editorAt,
        processTitle:n.windowMs,total:n.totalMs};
      out.result='passed-local';
      return out;
    }
    if (guestStatus === 'returned') {
      const r = record;
      if (!(offline && registration === 'passed' && host.artifacts === 'passed' && r?.schema === 'editorlm.qa.windows.update.v1' &&
        r.result === 'passed' && r.revision === revision && r.details?.passed === true && r.details.revision === revision &&
        r.details.handoff === 'isolated-supervisor' && r.details.installSource === 'independent-local-media' && r.base === out.base && r.target === out.target &&
        r.installerSha256?.toLowerCase() === out.installerSha256 && r.localOnly === true &&
        r.liveRegistration === false && r.liveUpdate === false && r.windowsPromptTested === false &&
        r.registrationEvidence === 'verified-independent')) {
        out.stages.guestIdentity = out.stages.guestPrerequisites = 'unverified';
        out.reason = 'invalid-guest-evidence';
        return out;
      }
      out.labTimingMs = labTimings(host, r, evidence.lab);
      if (host.accountScenario) {
        out.stages.syntheticAccount='verified-local-only';
        if (host.labCore) out.stages.developmentCore='verified-local-only';
        out.accountStatusMarker=require('./windows-update-lab-provider.cjs').accountStatusMarker(evidence.lab.provider,evidence.lab.runs);
      }
      out.stages.visibleEditor = 'observed';
      out.stages.codexSignInView = 'observed';
      out.stages.installedProtocol = 'verified';
      out.stages.markedInstallerLaunch = out.stages.installerRelaunch = 'not-run';
      out.stages.labTransfer = 'verified';
      out.stages.applicationQuit = out.stages.singleSave = out.stages.settingsRetained = 'observed';
      out.stages.workbenchReloadNotice = r.details.runs.some(run=>run.events.some(e=>e.event==='reload-visible' ||
        e.event==='reload-sample' && e.seen))?'observed':'not-observed';
      out.reloadSamples = r.details.runs.map(run=>Math.max(...run.events.filter(e=>e.event==='reload-sample').map(e=>e.samples)));
      out.stages.codexReloadNotice = r.details.runs.some(run=>run.events.some(e=>e.event==='codex-reload-visible' ||
        e.event==='codex-reload-sample' && e.seen))?'observed':'not-observed';
      out.codexReloadSamples = r.details.runs.map(run=>Math.max(...run.events.filter(e=>e.event==='codex-reload-sample').map(e=>e.samples)));
      out.stages.workspaceTrust = out.stages.recovery = 'no-prompt-observed';
      for (const [name,event] of [['windowRestore','restored-source'],['previewRestore','restored-preview']]) {
        if (r.details[name] === 'observed' && r.details.runs[1].events.some(e => e.event === event))
          out.stages[name] = 'observed';
      }
      const observed = list => list.every(k => r.details?.checks?.[k] === true) ? 'passed' : 'failed';
      out.stages.isolatedGate = observed(gateSteps);
      out.stages.separateInstaller = observed(installSteps);
      out.stages.savedContentAfterExplicitOpen = observed(['savedContentAfterExplicitOpen']);
      out.stages.reopenedLabCopy = observed(['reopened']);
    } else if (guestStatus === 'failed') {
      out.stages.isolatedGate = out.stages.separateInstaller = out.stages.savedContentAfterExplicitOpen = 'unverified';
      out.reason = 'guest-run-failed';
      const lab = evidence.lab;
      if (lab?.runId === host.runId && lab.revision === revision && lab.installerSha256 === out.installerSha256 &&
          !lab.passed && isDeepStrictEqual(record?.details,lab)) {
        // No raw errors, paths or setup arguments in the report. A checkpoint
        // identifies where the guest stopped, not which checks already passed.
        const stage = lab.stage;
        if (/^(?:(?:copy|launch|assert)-(?:before|after)|independent-local-install)$/.test(stage))
          out.guestCheckpoint = stage;
        if (lab.platformFailure === 'Protocol') out.reason = 'guest-protocol-mismatch';
        if (lab.installation?.timedOut === true) out.reason = 'guest-setup-timeout';
      }
      return out;
    }
    if (Object.values(out.stages).includes('failed')) return out;
    if (!host.inputs || host.artifacts !== 'passed' || guestStatus === 'blocked' ||
        registration !== (offline ? 'passed' : 'ready')) out.result = 'blocked';
    else if (!offline && guestStatus === 'not-run') out.result = 'ready';
    else if (offline && guestStatus === 'returned') out.result = 'passed-local';
    return out;
  } catch (error) {
    out.reason = error instanceof LabError ? error.message : 'incomplete-lab';
    out.stages.guestIdentity = out.stages.guestPrerequisites = out.stages.isolatedGate = 'unverified';
    return out;
  } finally {
    verifyLifecycle(out, evidence.lifecycle || 'not-run', evidence.setup, evidence.cleanup);
  }
}

function save(report, file, obj) {
  const bytes = Buffer.from(JSON.stringify(obj,null,2)+'\n');
  fs.writeFileSync(path.join(report,file), bytes, {flag:'wx'});
  return createHash('sha256').update(bytes).digest('hex');
}
function hostCode(host) {
  const states = [host.artifacts,host.registration.state];
  return states.includes('failed') ? 1 : states.includes('blocked') ? 2 : 0;
}
function installed(sample) {
  return sample?.exitCode === 0 && sample.timedOut === false &&
    Number.isSafeInteger(sample.elapsedMs) && sample.elapsedMs > 0 && sample.elapsedMs <= 600000;
}
function verifyLifecycle(out, lifecycle, setup, cleanup) {
  const stages = out.stages;
  stages.freshGuest = stages.guestCleanup = 'not-run';
  if (lifecycle === 'not-run' && out.result !== 'passed-local') return;
  stages.freshGuest = setup?.schema === 'editorlm.qa.windows.setup.v1' &&
    setup.runId === out.runId && setup.isolated === true && setup.fresh === true && installed(setup) &&
    setup.base === out.base && hex.test(setup.installerSha256) && setup.installerSha256 === out.baseInstallerSha256 ?
    'passed' : 'failed';
  if (stages.freshGuest === 'passed') {
    out.labTimingMs ||= {};
    out.labTimingMs.freshInstaller = setup.elapsedMs;
  }
  stages.guestCleanup = (lifecycle === 'cleaned' || lifecycle === 'preparing') && cleanup?.schema === 'editorlm.qa.windows.cleanup.v1' &&
    cleanup.runId === out.runId && cleanup.attempted === true && cleanup.removedVM === true && cleanup.removedDisk === true &&
    cleanup.removedTemporaryFiles === true ? 'passed' : 'failed';
  if (stages.freshGuest !== 'passed' || stages.guestCleanup !== 'passed') {
    out.result = 'failed';
    out.reason = stages.guestCleanup === 'failed' ? 'guest-cleanup-not-confirmed' : 'guest-setup-not-confirmed';
  }
}
// The caller retained this digest in memory from the writer, independently
// of the report folder. Recompute the two complete bundles as a second check.
function checkedHost(file, digest, revision, readInputs = verifiedBundle) {
  must(fs.statSync(file).size <= 256 * 1024, 'oversized-record');
  const data = fs.readFileSync(file);
  must(hex.test(digest) && createHash('sha256').update(data).digest('hex') === digest, 'host-record-changed');
  const host = JSON.parse(data.toString('utf8'));
  must(host.revision === revision && ['check','offline','relaunch'].includes(host.mode), 'wrong-origin');
  if (host.artifacts === 'passed' || host.inputs) {
    const observed = readInputs(revision,host.mode,undefined,host.inputs?.previous);
    must(host.artifacts === 'passed' && isDeepStrictEqual(host.inputs,observed), 'inputs-changed');
    host.inputs = observed;
  }
  return host;
}
function finish(report, previous, revision, guestStatus, lifecycle, pin, omissions) {
  let out;
  try {
    const day = path.dirname(report);
    must(path.dirname(day) === path.dirname(path.dirname(previous)) &&
      /^\d{6}-desktop-qa-local-[A-Za-z0-9_-]{6}$/.test(path.basename(previous)) &&
      fs.lstatSync(previous).isDirectory() && git(['rev-parse','HEAD']).trim() === revision, 'wrong-origin');
    const run = json(child(previous,'result.json'));
    const host = checkedHost(child(previous,'unattended-host.json'),pin,revision);
    must(run.test === localLabel && run.revision === revision && !run.signal && run.exitCode === hostCode(host) &&
      run.outcome === (run.exitCode === 0 ? 'passed' : 'failed'), 'invalid-host-run');
    if (host.registration.state === 'passed') {
      must(verifyRegistration(child(previous,proofName),host.registration.sha256,revision).state === 'verified-independent' &&
        sha(registrationEvidence(previous,revision)) === host.registration.evidenceSha256, 'invalid-registration');
    }
    must(host.runId === path.basename(path.dirname(previous)) + '/' + path.basename(previous), 'unrelated-run');
    const optional = name => { try { return json(child(previous,name)); } catch { return null; } };
    out = summarize(host, guestStatus, optional('windows-isolated-update.json'), revision,
      {lifecycle,lab:optional('lab-result.json'),setup:optional('guest-setup.json'),cleanup:optional('guest-cleanup.json')});
    out.hostRecordSha256 = pin;
    if (host.registration.sha256) out.registrationSha256 = host.registration.sha256;
    out.evidence = path.basename(path.dirname(previous)) + '/' + path.basename(previous);
    if (optional('lab-result.json')?.supplementalStartup===true)
      out.supplementalStartup='extra-restarts-before-and-after-install';
    if (guestStatus === 'blocked' && omissions) {
      out.missing = [...(out.missing || []), ...omissions.split(',').filter(s => /^[A-Za-z0-9. -]{2,42}$/.test(s))];
    }
  } catch (error) {
    const reason = error instanceof LabError ? error.message : 'invalid-or-missing-evidence';
    out = {schema, result:'failed', localOnly:true, releaseEligible:false, reason, stages:{...untested,
      installerInputs:'unverified',localRegistration:'unverified',isolatedGate:'unverified',separateInstaller:'unverified',
      guestCleanup:lifecycle === 'not-run' ? 'not-run' : 'unverified'}};

  }
  save(report,summaryFile,out);
  console.log(JSON.stringify(out));
  return out.result === 'failed' ? 1 : out.result === 'blocked' ? 2 : 0;
}

if (require.main === module) {
  const [action,...args] = process.argv.slice(2);
  const report = process.env.EDITORLM_TEST_REPORT;
  if (!report || !['prepare','finish'].includes(action)) throw Error('Use scripts/Test-DesktopUnattended.ps1');
  if (action === 'prepare') {
    const synthetic=args.at(-1)==='--synthetic-account';
    if (synthetic) {
      must(args[0]==='offline','unexpected-account-fixture');
      args.pop();
    }
    const coreFlag=/^--lab-core-(active|retry|expiry)$/.exec(args.at(-1));
    if (coreFlag) {
      must(synthetic && args[3]==='2.7.65' && args.length===5,'unexpected-core-experiment');
      args.pop();
    }
    must(args.length === 3 || (args.length===4 && /^\d+\.\d+\.\d{1,4}$/.test(args[3])),'unexpected-extra-input');
    const host = prepare(report,...args);
    if (synthetic) host.accountScenario='loopback-fixture';
    if (coreFlag) host.labCore=require('./windows-update-lab-isolation.cjs').identity(coreFlag[1]);
    console.log('Host record SHA256: ' + save(report,'unattended-host.json',host));
    process.exitCode = hostCode(host);
  }
  else process.exitCode = finish(report,...args);
}
module.exports = {validatePair,accessPins,checkedHost, verifyTransfer, registrationEvidence, verifyLifecycle, labTimings, bundle, release, verifySource, allowedChange, summarize, registration, finish, gateSteps, installSteps};
