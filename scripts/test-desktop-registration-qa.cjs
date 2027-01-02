'use strict';

// Never forward the Auth harness's raw output. It may contain synthetic credentials.
// Only explicit --prepare-* actions fetch dependencies. The account flow itself is local.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const source = [
  'scripts/test-desktop-registration.cjs', 'scripts/test-accounts-auth.cjs', 'scripts/account-service-setup.cjs', 'scripts/protected-signing-key.cjs',
  'scripts/prepare-accounts-baseline.cjs', 'scripts/prepare-billing-schema.cjs', 'scripts/prepare-capability-publication.cjs',
  'src/capabilities/contracts.ts', 'src/capabilities/signatures.ts', 'src/capabilities/state.ts',
  'src/core/agentHosts.ts', 'src/shared/atomicReplace.ts', 'package-lock.json', 'tsconfig.json',
  'desktop/access/lease.cjs', 'desktop/access/updates.cjs', 'desktop/access/update-status.cjs',
  'gateway/account-service/*.py', 'gateway/account-service/*.js', 'gateway/account-service/account.css',
  'gateway/account-service/.python-version', 'gateway/account-service/requirements.txt', 'gateway/account-service/email-templates', 'gateway/account-service/legal',
  'gateway/account-service/school-mcp/package.json', 'gateway/account-service/landing', 'gateway/account-service/office_schema.sql', 'gateway/account-service/sql',
  'gateway/supabase/baseline', 'gateway/supabase/credit-*.sql',
  'gateway/skill-service/capability-releases', 'resources/capability-trust.json',
];

function options(argv, env, platform = process.platform) {
  if (argv.length > 1 || (argv.length && !['--check', '--diagnose', '--prepare-and-run', '--prepare-tools'].includes(argv[0]))) {
    throw Error('arguments');
  }
  const mode = argv.length ? argv[0].slice(2) : 'offline';
  const missing = [];
  const distro = env.EDITORLM_TEST_WSL_DISTRO;
  const tools = env.EDITORLM_TEST_WSL_TOOLS;
  if (!['linux', 'win32'].includes(platform)) missing.push('EDITORLM_TEST_LINUX');
  if (platform === 'win32' && !/^Ubuntu-22\.04$/.test(distro || '')) missing.push('EDITORLM_TEST_WSL_DISTRO');
  const prepare = mode === 'prepare-and-run' || mode === 'prepare-tools';
  if (!prepare && !/^\/tmp\/elm-auth-qa-[a-z0-9_-]{8,40}$/.test(tools || '')) {
    missing.push('EDITORLM_TEST_WSL_TOOLS');
  }
  return { mode, missing, distro, tools: prepare ? '' : tools };
}

function git(args) {
  const result = spawnSync('git', args, { cwd: root, windowsHide: true, maxBuffer: 80 * 1024 * 1024 });
  if (result.status !== 0 || result.error) throw Error('source');
  return result.stdout;
}

function clean(revision) {
  return git(['rev-parse', 'HEAD']).toString().trim() === revision &&
    git(['status', '--porcelain', '--untracked-files=all']).length === 0;
}

function material(revision, diagnostic, journey = false, linked = false) {
  // A release proof always runs the assertion file from the archive. Local
  // assertions under development are allowed only when no proof is issued.
  const extra = journey ? ['desktop/access/gate.cjs', 'desktop/access/agent-selection.cjs',
    ...require('./test-desktop-registration-linked.cjs').localizedAccess,
    'scripts/test-desktop-registration-journey-flow.cjs', 'scripts/test-desktop-registration-controller.cjs'] : [];
  if (linked) {
    if (!journey || diagnostic) throw Error('linked-mode');
    const { pinnedFiles } = require('./test-desktop-registration-linked.cjs');
    const archive = git(['archive', '--format=zip', revision, '--', ...source, ...extra,
      'scripts/test-desktop-registration-offer.py', 'scripts/test-desktop-registration-client-flow.cjs',
      'desktop/test/registration-client.cjs', 'desktop/test/registration-versions.cjs',
      'desktop/access/manual-update.cjs', 'test/projectFixture.ts',
      'src', 'resources/project-shell', 'resources/Law', 'resources/templates/defaults']);
    const baseline = linked.forward ? Buffer.alloc(0) :
      git(['archive','--format=zip','--prefix=baseline/',linked.baseRevision,'--',...pinnedFiles(linked.basePins)]);
    const details = {revision, bytes:archive.length, client:linked, baseBytes:baseline.length};
    return Buffer.concat([Buffer.from(JSON.stringify(details) + '\n'), archive, baseline]);
  }
  const zip = git(['archive', '--format=zip', revision, '--', ...source, ...extra]);
  const header = JSON.stringify({ revision, ...(journey && { bytes: zip.length }) });
  if (diagnostic) {
    const test = path.join(__dirname, 'test-desktop-registration.cjs');
    if (!fs.lstatSync(test).isFile()) throw Error('fixture');
    return Buffer.concat([Buffer.from(JSON.stringify({ revision, fixture: fs.readFileSync(test).toString('base64') }) + '\n'), zip]);
  }
  return Buffer.concat([Buffer.from(header + '\n'), zip]);
}

function command({ mode, distro, tools }) {
  const script = path.join(__dirname, 'test-desktop-registration-qa-wsl.py');
  const windows = process.platform === 'win32';
  if (windows && !/^[A-Za-z]:\\/.test(script)) throw Error('checkout');
  const pythonScript = windows ? '/mnt/' + script[0].toLowerCase() + script.slice(2).replaceAll('\\', '/') : script;
  const args = ['-I', '-B', pythonScript, mode, tools || '-'];
  const system = process.env.SystemRoot;
  const exe = windows ? path.join(system, 'System32', 'wsl.exe') : '/usr/bin/python3';
  const cmd = windows ? ['-d', distro, '--cd', '/tmp', '--exec', '/usr/bin/python3', ...args] : args;
  const env = windows ? { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') } :
    { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' };
  return {exe, cmd, env};
}

async function holdTools(config, report) {
  const {exe, cmd, env} = command(config);
  const child = spawn(exe, cmd, { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(1));
    child.once('close', code => resolve(code ?? 1));
  });
  let cacheReady = false, receipt;
  try {
    const lines = require('node:readline').createInterface({input:child.stdout});
    for await (const line of lines) {
      const body = JSON.parse(line);
      if (!cacheReady && /^\/tmp\/elm-auth-qa-[a-z0-9_-]{8,40}$/.test(body.cache)) {
        cacheReady = true;
        console.log('EDITORLM_TEST_WSL_TOOLS=' + body.cache);
      } else receipt = body;
    }
  } finally { child.stdin.end(); }
  const completed = await done === 0 && cacheReady && receipt?.stage === 'consumed' && receipt?.reset === true;
  write(report, 'registration-tools.json', { cacheReady, consumed: completed, removed: receipt?.reset === true });
  return completed ? 0 : 1;
}

function run(config, revision) {
  const {exe, cmd, env} = command(config);
  const input = config.mode === 'check' ? undefined : material(revision, config.mode === 'diagnose');
  const result = spawnSync(exe, cmd, {
    cwd: root, input, windowsHide: true, encoding: 'utf8', maxBuffer: 16384, env,
  });
  let body;
  try { body = JSON.parse(result.stdout); } catch { /* no raw provider errors in reports */ }
  return { status: result.status, body };
}

const authNames = [
  "a fresh desktop registration resumes with one code and binds only the named window",
  "trial grants a valid desktop lease and browser and native installer redirects, with fixture storage",
  "the desktop downloader renews its grant and resumes a broken local HTTP transfer",
  "the returning user can sign in by code once without receiving another trial"
];
const serviceMinimum = {
  "test_desktop_signin": 19,
  "test_desktop_lease": 4,
  "test_desktop_public_trial": 10,
  "test_desktop_signup_download": 3
};
const required = {
  "test_desktop_signin": [
    "test_other_browser_and_wrong_callback_cannot_bind_or_redeem",
    "test_browser_approval_delay_has_five_minutes_but_proof_is_still_single_use",
    "test_native_setup_approves_ocr_once_before_handoff",
    "test_native_setup_can_connect_without_authorizing_ocr",
    "test_new_account_combines_trial_consent_and_connection_only_after_activation"
  ],
  "test_desktop_lease": [
    "test_offline_limit_and_earlier_paid_or_trial_end",
    "test_revocation_suspension_and_legacy_never_grant_access"
  ],
  "test_desktop_public_trial": [
    "test_desktop_public_enrollment_uses_the_configured_credit_site_without_cloud_invitation",
    "test_public_gate_does_not_grant_access_to_cloud_or_unentitled_identity",
    "test_200_credits_bound_a_shared_balance_and_do_not_promise_1000_pages"
  ],
  "test_desktop_signup_download": [
    "test_no_dead_or_substitute_link_when_the_selected_installer_was_withdrawn",
    "test_signup_acceptance_and_one_download"
  ]
};

function proof(revision, body) {
  const exact = require('node:util').isDeepStrictEqual;
  if (!/^[0-9a-f]{40}$/.test(revision) || body?.revision !== revision || body.stage !== 'complete' ||
      body.reset !== true || !exact(body.auth, authNames) || !Array.isArray(body.service)) throw Error('incomplete');
  const modules = Object.fromEntries(Object.keys(required).map(name => [name, new Set()]));
  for (const id of body.service) {
    const match = /^(test_desktop_\w+)\.\w+\.(test_\w+)$/.exec(id);
    if (!match || !modules[match[1]] || modules[match[1]].has(match[2])) throw Error('service');
    modules[match[1]].add(match[2]);
  }
  for (const [name, expected] of Object.entries(required)) {
    if (modules[name].size < serviceMinimum[name] ||
        expected.some(test => !modules[name].has(test))) throw Error('service');
  }
  const m = body.observed;
  const trial = {entries: 1, units: 200000000, allowance: 200000000, assignments: 1, months: 1};
  const resumed = m?.download?.resumed;
  if (!Number.isSafeInteger(resumed) || resumed < 1 || resumed > 8192 || !exact(m, {
    newAccount: true, emailAccepted: 303, callback: 'editorlm://account/sign-in', stateMatched: true,
    wrongVerifier: 410, redeemed: 200, replayed: 410, initial: trial, repeatedConsent: trial,
    registrationEmails: 1, signedLeaseValid: true,
    download: { resumed, grants: 2, storageRequests: 2, verifiedTransfers: 2 },
    returningUser: trial, returnEmails: 1,
  })) throw Error('observations');
  return {
    schema: 'editorlm.qa.desktop.registration.v1', revision, result: 'passed', localOnly: true,
    registration: m.newAccount, emailVerified: m.emailAccepted === 303 && m.registrationEmails === 1,
    pkce: m.stateMatched && m.wrongVerifier === 410, oneTimeRedeem: m.redeemed === 200 && m.replayed === 410,
    entitlement: m.signedLeaseValid, callback: m.callback,
  };
}

function write(report, name, value) {
  const data = JSON.stringify(value, null, 2) + '\n';
  fs.writeFileSync(path.join(report, name), data, { flag: 'wx', mode: 0o600 });
  return createHash('sha256').update(data).digest('hex');
}

function main(argv, env) {
  const report = env.EDITORLM_TEST_REPORT;
  const pre = { schema: 'editorlm.qa.desktop.registration.preflight.v1', ready: false, missing: [] };
  let saved = false;
  try {
    const config = options(argv, env);
    pre.missing = config.missing;
    if (pre.missing.length) return 2;
    if (config.mode === 'prepare-tools') {
      saved = true;
      return holdTools(config, report);
    }
    const revision = git(['rev-parse', 'HEAD']).toString().trim();
    if (!/^[a-f0-9]{40}$/.test(revision)) throw Error('source');
    const diagnostic = config.mode === 'diagnose';
    const runId = [path.basename(path.dirname(report)), path.basename(report)].join('/');
    if (!/^\d{4}-\d{2}-\d{2}\/\d{6}-[a-zA-Z0-9-]+$/.test(runId)) throw Error('report');
    if (!diagnostic && config.mode !== 'check' && !clean(revision)) throw Error('dirty');
    const { status, body } = run(config, revision);
    if (status === 2 && body?.stage === 'dependencies') pre.missing.push('EDITORLM_TEST_WSL_TOOLS');
    pre.ready = body?.ready === true;
    write(report, 'registration-preflight.json', pre);
    saved = true;
    if (pre.missing.length) return 2;
    if (status !== 0 || !pre.ready) {
      const stage = ['environment', 'source', 'dependencies', 'preparation', 'compile', 'initdb', 'startup',
        'service', 'registration', 'reset', 'cleanup'].includes(body?.stage) ? body.stage : 'runtime';
      const location = /^test-(?:accounts-auth|desktop-registration)\.cjs:\d{1,5}:\d{1,4}$/.test(body?.location) ?
        body.location : undefined;
      const reason = /^(?:missing-file|module|import|postgres|assertion|dependencies|timeout|verification|unittest|child)$/.test(body?.reason)
        ? body.reason : 'verification';
      const workerLine = Number.isSafeInteger(body?.line) ? body.line : undefined;
      const diagnosticFrame = /^[a-zA-Z_][a-zA-Z0-9_]{0,60}\.py:\d{1,5}$/.test(body?.frame) ? body.frame : undefined;
      const errorType = /^[A-Za-z]{1,35}(?:Error|Exception)$/.test(body?.errorType) ? body.errorType : undefined;
      write(report, 'registration-evidence.json', { result: 'failed', stage, runId, location, reason,
        workerLine, diagnosticFrame, errorType });
      console.error('Local registration failed in', stage, location || '');
      return 1;
    }
    if (config.mode === 'check') return body.stage === 'dependencies' ? 0 : 1;
    const contract = proof(revision, body);
    const cleanSource = !diagnostic && clean(revision);
    if (!diagnostic && !cleanSource) throw Error('source-changed');
    write(report, 'registration-evidence.json', {
      result: diagnostic ? 'diagnostic' : 'passed', runId, cleanSource, revision,
      localAuthChecks: body.auth.length, serviceTests: body.service.length, observed: body.observed,
      authCases: body.auth, serviceCases: body.service,
      creditSource: 'synthetic-desktop-policy', liveOfferVerified: false,
      trialMonths: body.observed.initial.months, initialCredits: body.observed.initial.units / 1000000,
      repeatedLoginCredits: body.observed.returningUser.units / 1000000, trialAssignments: body.observed.returningUser.assignments,
      localMail: true, httpForms: true, browserUi: false, nativeCallbackDispatch: false,
      realWindowsInstaller: false, syntheticRangeResume: true, disposableDatabaseRemoved: true,
      dependencyPreparation: config.mode === 'prepare-and-run',
    });
    if (diagnostic) {
      console.log('Local registration diagnostic passed. No release contract issued.');
      return 0;
    }
    const sha = write(report, 'registration-contract.json', contract);
    console.log('Local registration verified. Contract SHA256', sha);
    return 0;
  } finally {
    if (!saved) write(report, 'registration-preflight.json', pre);
  }
}

module.exports = { options, proof, main, authNames, required, serviceMinimum, material, command };
if (require.main === module) {
  require('./test-report.cjs').superviseEntry('desktop-registration-qa');
  Promise.resolve().then(() => main(process.argv.slice(2), process.env)).then(code => { process.exitCode = code; })
    .catch(() => { console.error('Local registration test could not complete.'); process.exitCode = 1; });
}
