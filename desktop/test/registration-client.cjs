'use strict';
// Registration QA only. Same disposable Electron profile and same account
// service as the PKCE exchange. No OS storage, downloads or host editor.
// The broker's startup notifications here are fixtures. The native guest
// tests own evidence of a visible workbench, installation and restoration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {isDeepStrictEqual} = require('node:util');
const {randomUUID} = require('node:crypto');
const {controller} = require('../../scripts/test-desktop-registration-controller.cjs');
const {leaseExpiry} = require('../access/lease.cjs');
const {updateStatus} = require('../access/update-status.cjs');
const codex = 'openai.chatgpt';

function scratch() {
  const dir = fs.realpathSync.native(os.tmpdir());
  const name = path.basename(dir);
  assert.ok(/^(?:elm-registration-[\w-]{8,40}|elm-[a-zA-Z0-9]{6})$/.test(name) &&
    !/[\\/][^\\/]*\bdropbox\b[^\\/]*[\\/]/i.test(dir), 'isolated test root required');
  return dir;
}

// Transpile the existing fixture and its emitted local imports, inside the
// private source archive. The registration worker already pins TypeScript.
function compileProject(ts, options) {
  const root = path.join(scratch(), 'src');
  assert.ok(fs.realpathSync.native(process.cwd()) === root && path.resolve(__dirname,'../..') === root);
  const seen = new Set();
  function compile(id) {
    if (seen.has(id)) return;
    assert.ok(/^src\/[\w./-]+$/.test(id) || id === 'test/projectFixture');
    assert.ok(!id.includes('..'));
    seen.add(id);
    const name = id + (fs.existsSync(id + '.ts') ? '.ts' : '.js');
    const input = fs.readFileSync(name, 'utf8');
    const result = ts.transpileModule(input,{fileName:name, compilerOptions:options, reportDiagnostics:true});
    assert.equal(result.diagnostics.length, 0);
    const output = 'out/' + id + '.js';
    fs.mkdirSync(path.dirname(output), {recursive:true});
    if (fs.existsSync(output)) assert.ok(fs.readFileSync(output,'utf8') === result.outputText);
    else fs.writeFileSync(output,result.outputText,{flag:'wx'});
    for (const m of result.outputText.matchAll(/\brequire\(["'](\.[\w./-]+)\.js["']\)/g)) {
      compile(path.posix.join(path.posix.dirname(id),m[1]));
    }
  }
  compile('test/projectFixture');
  compile('src/project/setupFolder');
}

// Model only the external shell and agent initialization. The real gate
// owns the session, revocation, offer latching and update status transitions.
function clientAdapter() {
  let route;
  function attach({app, proc, modules, BrowserWindow, root}) {
    delete proc.env.EDITORLM_SETUP_SIGN_IN;
    delete proc.env.EDITORLM_SETUP_AGENTS;
    app.releaseSingleInstanceLock = () => {};
    BrowserWindow.prototype.destroy = function () { this.emit('closed'); };
    modules['node:fs'] = {...modules['node:fs'], promises:{rm:async () => {}}};
    modules['./updates.cjs'] = {compare:require(path.join(root,'updates.cjs')).compare, components:async () => ({confirm:async () => {}})};
    modules['./update-status.cjs'] = require(path.join(root,'update-status.cjs'));
    modules['./manual-update.cjs'] = require(path.join(root,'manual-update.cjs'));
    modules['./builtin-cache.cjs'] = {refreshBuiltinCache:async () => {}};
    modules['./diagnostics.cjs'].issueCode = () => undefined;
    modules['./prepare-agents.cjs'] = {
      settleLaunchChecks: tasks => Promise.all(tasks),
      bundledCopilotVersion: () => undefined,
      planAgents: (_options,first,selected) => {
        assert.ok(first === codex && selected?.length === 1 && selected[0] === first);
        return {first,foreground:[],deferred:[]};
      },
    };
    modules['./session-broker.cjs'] = {startBroker:async (_dir, handler) => {
      assert.ok(!route && typeof handler === 'function');
      route = handler;
    }};
  }
  return {attach, async session(action) {
    assert.ok(route && ['/ready','/workspace-ready','/update','/update-offer'].includes(action));
    return route(action);
  }};
}

const patch = version => Number(version.split('.')[2]);
const nextPatch = version => version.replace(/\d+$/, String(patch(version) + 1));
const forward = version => version.replace(/\d+$/, String(60000 + patch(version)));
const isForward = version => patch(version) >= 60000;

async function redirect(request, token, offer) {
  const response = await request(offer.path,{headers:{Authorization:'Bearer ' + token},method:'GET',redirect:'manual'});
  const expected = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' +
    offer.version+'/windows/'+offer.file+'?sp=r&sr=b&spr=https&sig=local-test';
  assert.ok(response.status===303 && response.headers.get('location')===expected, 'unexpected local redirect');
  return response.status;
}

function validateOffer(base, offer) {
  assert.ok(offer && isDeepStrictEqual(Object.keys(offer).sort(), ['bytes','file','path','sha256','signatureStatus','version']));
  assert.ok(offer.signatureStatus === 'unsigned' && updateStatus({base,release:offer,platform:'windows'}).availableVersion === offer.version);
}

async function runClient({storage,origin,publicKey,post,account,base,offer,request}) {
  validateOffer(base,offer);
  const prior = !isForward(offer.version);
  assert.ok(typeof request === 'function');
  const current = require('../../package-lock.json').version;
  assert.ok(prior ? nextPatch(base) === offer.version && current === offer.version
    : forward(base) === offer.version && current === base);
  const {initializeTestProject} = require('../../out/test/projectFixture.js');
  const {hasDesktopProjectShell} = require('../../out/src/project/setupFolder.js');
  const {readProjectCapabilities} = require('../../out/src/capabilities/projectState.js');
  const saved = storage.saved();
  assert.ok(saved.userId === account && saved.agentSelection === codex &&
    leaseExpiry(saved.lease,publicKey,account) > Date.now() && !leaseExpiry(saved.lease,publicKey,randomUUID()));
  const project = fs.mkdtempSync(path.join(scratch(),'registration-project-'));
  const draft = path.join(project,'work','sample.md');
  const sample = '# Isolated QA\n\nStored in the project.\n';
  const verifyProject = async () => {
    assert.ok(await hasDesktopProjectShell(project));
    const state = await readProjectCapabilities(project);
    assert.deepEqual(state.hosts, ['codex']);
    assert.ok(state.enabled['editorlm.core'] && !state.pendingReload && fs.readFileSync(draft,'utf8') === sample);
  };
  let downloadRedirect;
  try {
    for (const version of [base,offer.version]) {
      const client = clientAdapter();
      const gate = controller(storage,{origin,publicKey,post,client,version,baseline:prior && version === base});
      try {
        await gate.verify(account);
        assert.deepEqual(gate.calls,['entitlement']);
        assert.ok(!gate.opened.length);
        assert.equal((await client.session('/update')).state,'preparing');
        if (version === base) {
          assert.ok(!await hasDesktopProjectShell(project));
          await initializeTestProject(project);
          fs.writeFileSync(draft,sample,{flag:'wx'});
        }
        await verifyProject();
        assert.equal((await client.session('/ready')).ready,true);
        assert.equal((await client.session('/workspace-ready')).acknowledged,true);
        const status = await client.session('/update');
        assert.deepEqual(gate.calls,['entitlement','entitlement']);
        const latest = storage.saved();
        assert.ok(latest.userId === account && latest.accessToken === saved.accessToken &&
          leaseExpiry(latest.lease,publicKey,account)>Date.now() &&
          isDeepStrictEqual(latest.lease.releases?.windows,offer));
        const shown = await client.session('/update-offer');
        assert.equal(status?.currentVersion,version);
        assert.equal(status.busy,false);
        if (version === base) {
          assert.equal(status.state,'available');
          assert.ok(status.availableVersion===offer.version && shown?.availableVersion===offer.version &&
            shown.inlineOffer===true && shown.unsigned===true && shown.sizeMB===Math.ceil(offer.bytes/1048576));
          downloadRedirect = await redirect(request,latest.accessToken,offer);
        } else {
          assert.equal(status.state,'current');
          assert.ok(!status.availableVersion && shown === undefined);
        }
        assert.ok(await client.session('/update-offer') === undefined && !gate.opened.length);
      } finally {gate.close();}
    }
    await verifyProject();
  } finally {
    fs.rmSync(project,{recursive:true,force:false});
  }
  assert.ok(!fs.existsSync(project));
  return {controller:'gate.cjs',ui:'fixture',base,target:offer.version,savedProfile:true,
    project:'initialized-retained-removed',available:true,offerShownOnce:true,currentAtTarget:true,downloadRedirect,
    baseGate:prior?'baseline/desktop/access':'desktop/access',targetGate:'desktop/access'};
}

module.exports = {compileProject,runClient,clientAdapter};
