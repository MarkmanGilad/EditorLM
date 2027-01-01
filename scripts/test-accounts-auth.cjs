// Real Supabase Auth contract tests; no Docker, production URL or provider key.
// Supply an upstream Auth executable with EDITORLM_TEST_AUTH_BIN. On Windows,
// our isolated upstream build omits only the Unix SO_REUSEPORT listener option.
const assert = require('node:assert/strict');
const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { resolve, join, dirname } = require('node:path');
const { spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { prepareBaseline } = require('./prepare-accounts-baseline.cjs');
const { newPayload, loginSql } = require('./account-service-setup.cjs');
const root = resolve(__dirname, '..');
const binary = process.env.EDITORLM_TEST_AUTH_BIN || join(root, '.test-runtime/auth-tools/auth.exe');
const psql = process.env.EDITORLM_TEST_PSQL || join(root, '.test-postgres/pgsql/bin/psql.exe');
const postgrest = process.env.EDITORLM_TEST_POSTGREST || join(root, '.test-runtime/auth-tools/postgrest-v16.2/postgrest.exe');
const pgPort = Number(process.env.EDITORLM_TEST_PGPORT || 55439);
if (![binary, psql, postgrest].every(existsSync) || !Number.isInteger(pgPort) || pgPort < 1024 || pgPort > 65535) {
  throw new Error('Configure local Auth, PostgREST and psql executables and a local PostgreSQL port');
}
const database = `editorlm_auth_test_${randomBytes(8).toString('hex')}`;
const webRole = `editorlm_web_test_${randomBytes(8).toString('hex')}`;
const restRole = `editorlm_rest_test_${randomBytes(8).toString('hex')}`;
const python = process.env.EDITORLM_TEST_PYTHON || join(root, '.test-runtime/Scripts/python.exe');
const jwtSecret = randomBytes(48).toString('base64url');
const trialIdentityKey = randomBytes(32).toString('base64');
let accountWebBase, enableTrialsThroughAdmin;
let standaloneBrowserCookie, standaloneUserId;
const origin = 'http://localhost:31991'; // Not listened on; redirects are inspected, never followed.
const callback = `${origin}/auth/complete`;
const oauthCallback = `${origin}/auth/browser-complete`;
let base, child, webChild, restChild, smtp, created = false, webRoleCreated = false, restRoleCreated = false, assertions = 0;
let startupLog = '';
const mail = [];
const journey = process.argv.length === 3 && process.argv[2] === '--desktop-journey' && /^\d+$/.test(process.env.EDITORLM_TEST_FORM_FD || '');
const desktopOnly = journey || (process.argv.length === 3 && process.argv[2] === '--desktop');
const recipients = [];
const linkedClient = journey && process.env.EDITORLM_TEST_LINKED_CLIENT === '1';
const recipientCounts = [];
if (process.argv.length > 2 && !desktopOnly) throw new Error('Only --desktop is supported');
let templates;
const sockets = new Set();
const b64 = value => Buffer.from(value).toString('base64url');
const pkce = () => {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const claims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
function testAdminToken() {
  const unsigned = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  return `${unsigned}.${createHmac('sha256', jwtSecret).update(unsigned).digest('base64url')}`;
}
function sql(statement, db = database) {
  return new Promise((accept, reject) => {
    const proc = spawn(psql, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'postgres', '-d', db], {
      windowsHide: true, cwd: root, env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '5', PGPASSWORD: '' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '', error = '';
    const timer = setTimeout(() => proc.kill(), 20000);
    proc.stdout.on('data', data => output += data);
    proc.stderr.on('data', data => error += data);
    proc.stdin.on('error', () => {}); // Preserve psql's actual rejection on early pipe close.
    proc.once('error', err => { clearTimeout(timer); reject(err); });
    proc.once('close', code => { clearTimeout(timer); code === 0 ? accept(output.trim()) : reject(new Error(error || `psql exit ${code}`)); });
    proc.stdin.end(statement);
  });
}
async function request(path, { method = 'GET', body, form, token, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    ...(form ? { body: new URLSearchParams(form) } : body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = {}; }
  return { status: response.status, data, location: response.headers.get('location') };
}
function expect(result, status) {
  assert.equal(result.status, status, `Auth HTTP ${result.status}, expected ${status}; code=${result.data.error_code || result.data.error || 'none'}`);
  return result.data;
}
const check = async (name, test) => { await test(); console.log(`ok ${++assertions} - ${name}`); };
async function startSmtp() {
  smtp = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.write('220 localhost ESMTP test sink\r\n');
    let buffer = '', reading = false, message = '', recipient, rcpts = 0;
    socket.on('data', data => {
      buffer += data.toString();
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n'), line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (reading) {
          if (line === '.') {
            recipients.push(recipient); recipientCounts.push(rcpts);
            recipient = undefined; rcpts = 0;
            mail.push(message); message = ''; reading = false; socket.write('250 accepted\r\n');
          }
          else message += `${line.replace(/^\.\./, '.')}\r\n`;
        } else if (/^EHLO|^HELO/i.test(line)) socket.write('250-localhost\r\n250 8BITMIME\r\n');
        else if (/^RCPT TO:/i.test(line)) {
          rcpts++;
          recipient = /^RCPT TO:\s*<([^>]+)>/i.exec(line)?.[1];
          socket.write('250 ok\r\n');
        } else if (/^DATA$/i.test(line)) { reading = true; socket.write('354 send message\r\n'); }
        else if (/^QUIT$/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  return smtp.address().port;
}
// Serve the exact code-only templates to the isolated desktop Auth process.
async function startTemplates() {
  const responses = new Map();
  for (const file of ['confirmation.html', 'magic-link.html']) {
    responses.set('/' + file, readFileSync(join(root, 'gateway/account-service/email-templates', file), 'utf8'));
  }
  templates = http.createServer((request, response) => {
    const body = responses.get(request.url);
    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(body);
  });
  templates.listen(0, '127.0.0.1');
  await once(templates, 'listening');
  return 'http://127.0.0.1:' + templates.address().port;
}
async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function emailCode(email, proof, legacyOptions = false) {
  const previous = mail.length;
  expect(await request(`/otp${legacyOptions ? '' : `?redirect_to=${encodeURIComponent(callback)}`}`, {
    method: 'POST', body: { email, create_user: true, code_challenge: proof.challenge, code_challenge_method: 's256', ...(legacyOptions ? { options: { email_redirect_to: callback } } : {}) },
  }), 200);
  const target = await verifyMail(previous);
  assert.equal(`${target.origin}${target.pathname}`, legacyOptions ? `${origin}/` : callback);
  return target.searchParams.get('code');
}
async function receivedMail(previous) {
  for (let attempt = 0; mail.length === previous && attempt < 60; attempt++) await delay(100);
  assert.ok(mail.length > previous, 'local SMTP received sign-in email');
  return mail[previous].replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replaceAll('&amp;', '&');
}
async function verifyMail(previous) {
  const decoded = await receivedMail(previous);
  const link = decoded.match(/href="(http[^"\s]*\/verify\?[^"\s]*)"/)?.[1];
  assert.ok(link, 'email contains Auth verification link');
  const parsed = new URL(link);
  assert.equal(parsed.origin, base);
  const verified = await request(`${parsed.pathname}${parsed.search}`);
  assert.equal(verified.status, 303);
  const target = new URL(verified.location);
  assert.equal(target.hash, '');
  assert.ok(target.searchParams.get('code'));
  return target;
}
const exchange = (code, verifier) => request('/token?grant_type=pkce', { method: 'POST', body: { auth_code: code, code_verifier: verifier } });
const refreshDesktop = token => request('/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: token } });
function totp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/=+$/, '')].map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest(), offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}
async function startRest() {
  await sql(`create role ${restRole} login noinherit in role anon, authenticated, service_role`, 'postgres');
  restRoleCreated = true;
  return launchRest(0);
}
async function launchRest(restarts) {
  const restPort = await freePort(), restBase = `http://127.0.0.1:${restPort}`;
  const restEnv = { ...process.env };
  for (const name of Object.keys(restEnv)) if (/^PGRST_/i.test(name)) delete restEnv[name];
  if (process.platform === 'win32') {
    const pathKey = Object.keys(restEnv).find(key => key.toLowerCase() === 'path') || 'PATH';
    restEnv[pathKey] = `${dirname(psql)};${restEnv[pathKey] || ''}`; // LIBPQ.dll; process-local, no installation.
  }
  Object.assign(restEnv, { PGRST_DB_URI: `postgresql://${restRole}@127.0.0.1:${pgPort}/${database}?sslmode=disable`,
    PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_DB_POOL: '3', PGRST_JWT_SECRET: jwtSecret,
    PGRST_JWT_AUD: 'authenticated', PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(restPort), PGRST_LOG_LEVEL: 'info' });
  restChild = spawn(postgrest, ['+RTS', '-N1', '-RTS'], { cwd: dirname(postgrest), env: restEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  restChild.on('error', () => {});
  const restClosed = new Promise(resolve => restChild.once('close', resolve));
  let restLog = '';
  for (const stream of [restChild.stdout, restChild.stderr]) stream.on('data', data => { restLog = (restLog + data).slice(-4000); });
  let restReady = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (restChild.exitCode !== null) {
      await restClosed; // Drain stderr before reporting a terminal startup failure.
      // The Windows test binary can exit immediately after its startup banner.
      // Retry only that pre-service exit, before any contract check or user request.
      if (process.platform === 'win32' && restChild.exitCode === 3 && restarts < 2 &&
          /^[^\r\n]*Starting PostgREST 16\.2\.\.\.$/.test(restLog.trim())) {
        console.warn('Local PostgREST exited before readiness (3). Retrying on a fresh loopback port.');
        return launchRest(restarts + 1);
      }
      throw new Error(`Local PostgREST exited (${restChild.exitCode}); ${restLog.replaceAll(jwtSecret, '[test secret]')}`);
    }
    try { restReady = (await fetch(`${restBase}/`, { signal: AbortSignal.timeout(1000) })).status === 200; } catch {}
    if (restReady) break;
    await delay(100);
  }
  assert.ok(restReady, 'local PostgREST healthy with a non-superuser authenticator');
  return restBase;
}
async function registerClient() {
  // Deliberately omit token_endpoint_auth_method: exercise the same default
  // confidential client that the owner creates through the hosted dashboard.
  const body = { redirect_uris: [oauthCallback], client_name: 'EditorLM local account test', client_type: 'confidential', grant_types: ['authorization_code', 'refresh_token'] };
  expect(await request('/oauth/clients/register', { method: 'POST', body }), 403);
  const client = expect(await request('/admin/oauth/clients', { method: 'POST', token: testAdminToken(), body }), 201);
  assert.ok(client.client_secret);
  assert.equal(client.token_endpoint_auth_method, 'client_secret_basic');
  return client;
}
async function startWebsite(restBase, client, input) {
  assert.ok(existsSync(python), 'Configure EDITORLM_TEST_PYTHON with account-service dependencies');
  const webPort = await freePort();
  await new Promise((accept, reject) => {
    const executable = linkedClient ? ['-I','-B','scripts/test-desktop-registration-offer.py']
      : ['gateway/account-service/live_auth_probe.py'];
    const probe = spawn(python, executable, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    webChild = probe;
    let output = '', error = '';
    const timer = setTimeout(() => probe.kill(), 30000);
    probe.stdout.on('data', data => { output += data; if (output.includes('account-probe-ready')) { clearTimeout(timer); accept(); } });
    probe.stderr.on('data', data => error += data);
    probe.once('error', err => { clearTimeout(timer); reject(err); });
    probe.once('close', code => { clearTimeout(timer); reject(new Error(error || 'Adapter probe closed before startup')); });
    probe.stdin.end(JSON.stringify({ auth_url: base, web_origin: origin, client_id: client.client_id, client_secret: client.client_secret,
      ...input, dsn: `postgresql://${webRole}@127.0.0.1:${pgPort}/${database}?sslmode=disable`, serve_port: webPort, rest_url: restBase, trial_identity_key: trialIdentityKey }));
  });
  const webBase = `http://127.0.0.1:${webPort}`;
  for (let attempt = 0; attempt < 40 && webChild.exitCode === null; attempt++) {
    try {
      const response = await fetch(`${webBase}/healthz`, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
      if (response.status === 200) return webBase;
    } catch {}
    await delay(100);
  }
  throw new Error('Account service did not become ready with the restricted test role');
}
async function desktopRegistration() {
  const { seedTrial, testRegistration, withInstaller } = require('./test-desktop-registration.cjs');
  await sql(`create role ${webRole} login in role editorlm_account_web`);
  webRoleCreated = true;
  const admin = expect(await request('/admin/users', { method: 'POST', token: testAdminToken(),
    body: { email: 'trial-admin@example.invalid', password: randomBytes(32).toString('base64url'), email_confirm: true } }), 200);
  await seedTrial(sql, admin.id);
  const restBase = await startRest();
  const client = await registerClient();
  const { privateKey, publicKey } = require('node:crypto').generateKeyPairSync('ed25519');
  const desktop_lease_key = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url').toString('base64');
  const site_origin = 'https://editorlm.com'; // Form Origin header only. Requests never leave localhost.
  await withInstaller(async (catalog, folder) => {
    const website = await startWebsite(restBase, client, { desktop_lease_key, site_origin, catalog });
    const scenario = journey ? require('./test-desktop-registration-journey-flow.cjs').enroll : testRegistration;
    await scenario({ sql, check, origin: site_origin, website, pkce, receivedMail, folder,
      recipient: index => recipients[index], mailCount: () => mail.length,
      linkedClient, recipientCount: index => recipientCounts[index],
      publicKey: publicKey.export({ format: 'pem', type: 'spki' }) });
  });
  console.log(`Fresh desktop credit checks passed: ${assertions}; synthetic users, local Auth and storage fixture.`);
}
async function main() {
  await sql(`do $$ begin
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    end $$;`, 'postgres');
  await sql(`create database ${database}`, 'postgres');
  created = true;
  await sql(`create schema auth; alter database ${database} set search_path = auth, public;`);
  const smtpPort = await startSmtp(), authPort = await freePort();
  base = `http://127.0.0.1:${authPort}`;
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^(GOTRUE_|DATABASE_URL$|DB_NAMESPACE$|API_EXTERNAL_URL$|PORT$)/i.test(name)) delete env[name];
  Object.assign(env, {
    GOTRUE_JWT_SECRET: jwtSecret, GOTRUE_JWT_EXP: '3600', GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_DB_DRIVER: 'postgres', DB_NAMESPACE: 'auth', DATABASE_URL: `postgres://postgres@127.0.0.1:${pgPort}/${database}?sslmode=disable`,
    API_EXTERNAL_URL: base, GOTRUE_API_HOST: '127.0.0.1', PORT: String(authPort), GOTRUE_SITE_URL: origin, GOTRUE_URI_ALLOW_LIST: `${callback},${oauthCallback},${origin}/auth/website-complete`,
    GOTRUE_MAILER_AUTOCONFIRM: 'false', GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_DISABLE_SIGNUP: 'false', GOTRUE_MAILER_URLPATHS_CONFIRMATION: '/verify', GOTRUE_MAILER_URLPATHS_MAGIC_LINK: '/verify',
    GOTRUE_SMTP_HOST: '127.0.0.1', GOTRUE_SMTP_PORT: String(smtpPort), GOTRUE_SMTP_ADMIN_EMAIL: 'noreply@example.invalid', GOTRUE_SMTP_MAX_FREQUENCY: '1s', GOTRUE_RATE_LIMIT_EMAIL_SENT: '1000',
    GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED: 'true', GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL: '0',
    GOTRUE_OAUTH_SERVER_ENABLED: 'true', GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION: 'false', GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH: '/oauth/consent',
    GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true', GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true', GOTRUE_LOG_LEVEL: 'error',
  });
  if (desktopOnly) {
    const templateBase = await startTemplates();
    Object.assign(env, {
      GOTRUE_MAILER_OTP_LENGTH: '8', GOTRUE_MAILER_OTP_EXP: '900',
      GOTRUE_MAILER_TEMPLATES_CONFIRMATION: templateBase + '/confirmation.html',
      GOTRUE_MAILER_TEMPLATES_MAGIC_LINK: templateBase + '/magic-link.html',
    });
  }
  child = spawn(binary, [], { cwd: dirname(binary), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', () => {});
  child.stdout.on('data', data => { startupLog = (startupLog + data).slice(-12000); });
  child.stderr.on('data', data => { startupLog = (startupLog + data).slice(-12000); });
  let healthy = false;
  for (let attempt = 0; attempt < 180; attempt++) {
    if (child.exitCode !== null) throw new Error(`Test Auth startup failed: ${startupLog.replaceAll(jwtSecret, '[test secret]')}`);
    try { healthy = (await request('/health')).status === 200; } catch {}
    if (healthy) break;
    await delay(250);
  }
  assert.ok(healthy, 'local Auth healthy within 45 seconds');
  // Real Auth-owned schema and verification trigger, not the SQL test's users fixture.
  await sql('grant usage on schema auth to anon, authenticated, service_role;');
  const baseline = await prepareBaseline(root, desktopOnly ? { ledgerUnit: 'microcredits' } : {});
  await sql(baseline.sql);
  if (desktopOnly) return desktopRegistration();
  await check('operator login handoff checks the baseline, rolls back unsafe grants and refuses overwrite', async () => {
    const payload = newPayload(baseline.manifest.sourceSha256);
    // Only change the fixed production role name to a random disposable fixture.
    const statement = loginSql(payload).replaceAll('editorlm_account_web_login', webRole);
    await assert.rejects(sql(statement.replaceAll(baseline.manifest.sourceSha256, '0'.repeat(64))), /account_setup_baseline_mismatch/);
    await sql('grant select on auth.users to editorlm_account_web');
    try { await assert.rejects(sql(statement), /account_setup_permissions_unsafe_rolled_back/); }
    finally { await sql('revoke select on auth.users from editorlm_account_web'); }
    assert.equal(await sql(`select count(*) from pg_roles where rolname='${webRole}'`), '0');
    await sql(statement);
    webRoleCreated = true;
    assert.equal(await sql(`select rolpassword='${payload.databaseVerifier}' from pg_authid where rolname='${webRole}'`), 't');
    await assert.rejects(sql(statement), /account_setup_login_already_exists_no_change/);
    assert.equal(await sql(`select rolpassword='${payload.databaseVerifier}' from pg_authid where rolname='${webRole}'`), 't');
  });
  await check('cloud approval survives actual store constraints, reload and repeated approval under the restricted role', async () => {
    await new Promise((accept, reject) => {
      const proc = spawn(python, ['live_auth_probe.py'], { cwd: join(root, 'gateway/account-service'),
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let error = '';
      const timer = setTimeout(() => proc.kill(), 15000);
      proc.stdout.resume(); proc.stderr.on('data', data => error += data);
      proc.stdin.on('error', () => {});
      proc.once('error', err => { clearTimeout(timer); reject(err); });
      proc.once('close', code => { clearTimeout(timer); code === 0 ? accept() : reject(new Error(error || 'Cloud approval probe failed')); });
      proc.stdin.end(JSON.stringify({ cloud_approval_only: true,
        dsn: `postgres://127.0.0.1:${pgPort}/${database}?user=${webRole}` }));
    });
  });
  await check('account-service startup rejects direct Auth reads, business privileges and latent role escalation', async () => {
    const probe = () => new Promise((accept, reject) => {
      const proc = spawn(python, ['live_auth_probe.py'], { cwd: join(root, 'gateway/account-service'),
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => proc.kill(), 15000);
      proc.stdin.on('error', () => {});
      proc.stdout.resume(); proc.stderr.resume(); // Only exit status; no credentials/diagnostics.
      proc.once('error', error => { clearTimeout(timer); reject(error); });
      proc.once('close', code => { clearTimeout(timer); accept(code); });
      proc.stdin.end(JSON.stringify({ authority_only: true,
        dsn: `postgres://127.0.0.1:${pgPort}/${database}?user=${webRole}` }));
    });
    assert.equal(await probe(), 0);
    for (const [grant, undo] of [
      [`grant select on auth.users to ${webRole}`, `revoke select on auth.users from ${webRole}`],
      [`grant select on auth.refresh_tokens to ${webRole}`, `revoke select on auth.refresh_tokens from ${webRole}`],
      [`grant select on public.credit_ledger to ${webRole}`, `revoke select on public.credit_ledger from ${webRole}`],
      [`grant delete on public.editorlm_accounts to ${webRole}`, `revoke delete on public.editorlm_accounts from ${webRole}`],
      [`grant execute on function public.get_current_editorlm_account() to ${webRole}`, `revoke execute on function public.get_current_editorlm_account() from ${webRole}`],
      [`grant create on schema editorlm_web to ${webRole}`, `revoke create on schema editorlm_web from ${webRole}`],
      [`grant usage on schema editorlm_private to ${webRole}`, `revoke usage on schema editorlm_private from ${webRole}`],
      [`create function editorlm_web.unapproved_fixture() returns integer language sql as $$ select 1 $$; grant execute on function editorlm_web.unapproved_fixture() to ${webRole}`,
        'drop function editorlm_web.unapproved_fixture()'],
      [`grant anon to ${webRole} with inherit false`, `revoke anon from ${webRole}`],
      [`alter role ${webRole} replication`, `alter role ${webRole} noreplication`],
      [`grant editorlm_account_web to ${webRole} with inherit false`, `grant editorlm_account_web to ${webRole} with inherit true`],
    ]) {
      await sql(grant);
      try { assert.equal(await probe(), 1, 'over-privileged or ineffective database role must fail startup'); }
      finally { await sql(undo); }
      assert.equal(await probe(), 0, 'restoring exact web-store authority permits startup after ' + undo);
    }
  });
  await check('reviewed first activation opens signup without an existing administrator', async () => {
    const historicalActivation = readFileSync(join(root, 'scripts/accounts-enable-beta-signup.sql'), 'utf8');
    const historicalPin = '48433c141130e8111e867e19df95fb7f1601d78d582427098fd6db252c897e4e';
    assert.equal(historicalActivation.split(historicalPin).length, 2, 'Historical activation pin must remain unchanged');
    // Only the disposable test copy targets this run's generated baseline.
    await sql(historicalActivation.replace(historicalPin, baseline.manifest.sourceSha256));
    assert.equal(await sql('select signup_enabled and grants_enabled and not checkout_enabled from public.embedding_service_config'), 't');
    assert.equal(await sql('select count(*) from public.editorlm_admins'), '0');
  });
  const restBase = await startRest();
  let desktop, browser, client;
  await check('raw OTP redirect belongs in query, not SDK-shaped options JSON', async () => {
    const proof = pkce();
    const code = await emailCode('legacy-shape@example.invalid', proof, true);
    expect(await exchange(code, proof.verifier), 200);
  });
  await check('email PKCE rejects the wrong verifier, grants once and cannot replay', async () => {
    const proof = pkce(), code = await emailCode('account-contract@example.invalid', proof);
    expect(await exchange(code, pkce().verifier), 400);
    desktop = expect(await exchange(code, proof.verifier), 200);
    assert.ok(desktop.user.email_confirmed_at);
    expect(await exchange(code, proof.verifier), 404);
    assert.equal(await sql(`select count(*) || ':' || sum(delta_tokens) from public.credit_ledger where account_id='${desktop.user.id}'`), '1:2000000');
  });
  await check('only operator can register the fixed browser OAuth client', async () => {
    client = await registerClient();
  });
  const oauth = form => request('/oauth/token', { method: 'POST', form,
    headers: { authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString('base64') } });
  await check('default confidential client rejects body credentials and a wrong Basic secret', async () => {
    const wrongMethod = expect(await request('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: 'synthetic-invalid', client_id: client.client_id, client_secret: client.client_secret } }), 400);
    assert.equal(wrongMethod.error_code, 'invalid_credentials');
    const wrongSecret = expect(await request('/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: 'synthetic-invalid' },
      headers: { authorization: 'Basic ' + Buffer.from(`${client.client_id}:wrong-synthetic-secret`).toString('base64') } }), 400);
    assert.equal(wrongSecret.error_code, 'invalid_credentials');
  });
  await check('browser OAuth creates independent credentials without a second email', async () => {
    const proof = pkce(), state = randomBytes(32).toString('hex'), mailCount = mail.length;
    const params = new URLSearchParams({ client_id: client.client_id, redirect_uri: oauthCallback, response_type: 'code', scope: 'email profile', state, code_challenge: proof.challenge, code_challenge_method: 'S256' });
    const authorization = await request(`/oauth/authorize?${params}`);
    assert.equal(authorization.status, 302);
    const authorizationId = new URL(authorization.location).searchParams.get('authorization_id');
    assert.ok(authorizationId);
    const details = expect(await request(`/oauth/authorizations/${authorizationId}`, { token: desktop.access_token }), 200);
    assert.equal(details.client.id, client.client_id);
    assert.equal(details.redirect_uri, oauthCallback);
    assert.equal(details.scope, 'email profile');
    const consent = expect(await request(`/oauth/authorizations/${authorizationId}/consent`, { token: desktop.access_token, method: 'POST', body: { action: 'approve' } }), 200);
    const redirect = new URL(consent.redirect_url);
    assert.equal(redirect.searchParams.get('state'), state);
    assert.equal(redirect.hash, '');
    const body = { grant_type: 'authorization_code', code: redirect.searchParams.get('code'), redirect_uri: oauthCallback, code_verifier: proof.verifier };
    expect(await oauth({ ...body, code_verifier: pkce().verifier }), 400);
    browser = expect(await oauth(body), 200);
    expect(await oauth(body), 400);
    assert.notEqual(browser.refresh_token, desktop.refresh_token);
    assert.notEqual(claims(browser.access_token).session_id, claims(desktop.access_token).session_id);
    assert.equal(claims(browser.access_token).sub, desktop.user.id);
    assert.equal(claims(browser.access_token).role, 'authenticated');
    assert.equal(claims(browser.access_token).aud, 'authenticated');
    expect(await request('/user', { token: browser.access_token }), 200);
    assert.equal(mail.length, mailCount);
  });
  await check('desktop and browser refresh independently, including concurrent refresh', async () => {
    const [a, b] = await Promise.all([refreshDesktop(desktop.refresh_token), oauth({ grant_type: 'refresh_token', refresh_token: browser.refresh_token })]);
    desktop = expect(a, 200);
    browser = expect(b, 200);
    expect(await request('/user', { token: desktop.access_token }), 200);
    expect(await request('/user', { token: browser.access_token }), 200);
    assert.notEqual(claims(browser.access_token).session_id, claims(desktop.access_token).session_id);
  });
  await check('product Auth adapter and restricted private store work with actual Auth and PostgreSQL', async () => {
    const webBase = await startWebsite(restBase, client, { desktop_access: desktop.access_token, user_id: desktop.user.id });
    accountWebBase = webBase;
    let uiAdminSession, uiAdminUser, uiAdminCookie, uiAdminCsrf, usageBrowserCookie;
    const fields = html => Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(match => [match[1], match[2]]));
    const page = (path, cookie) => fetch(`${webBase}${path}`, { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const form = (path, cookie, body) => fetch(`${webBase}${path}`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    async function openBrowser(access, target = 'account') {
      const proof = pkce(), state = randomBytes(32).toString('hex');
      const send = (path, body) => fetch(`${webBase}${path}`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${access}` }, body: JSON.stringify(body) });
      const start = await send('/api/browser/start', { state, challenge: proof.challenge, target, locale: 'en' });
      assert.equal(start.status, 200);
      const link = new URL((await start.json()).url);
      const bound = await page(link.pathname + link.search, '');
      assert.equal(bound.status, 303);
      const cookie = bound.headers.get('set-cookie').split(';')[0];
      const html = await (await page('/auth/browser/view', cookie)).text();
      const native = new URL(html.match(/href="(vscode:[^"]+)"/)[1].replaceAll('&amp;', '&'));
      const body = { state, code: native.searchParams.get('code'), verifier: proof.verifier };
      assert.equal((await send('/api/browser/inspect', body)).status, 200);
      assert.equal((await send('/api/browser/confirm', { ...body, approved: true })).status, 200);
      const finish = await form('/auth/browser/finish', cookie, { csrf: fields(html).csrf });
      assert.equal(finish.status, 303);
      return finish.headers.getSetCookie().find(value => value.startsWith('__Host-editorlm-session=')).split(';')[0];
    }
    await check('full email-to-completion-to-desktop flow uses real Auth, SMTP, HTTP and row locks', async () => {
      const proof = pkce(), state = randomBytes(32).toString('hex'), previous = mail.length;
      const send = (path, body) => fetch(`${webBase}${path}`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await send('/api/sign-in/start', { email: 'product-http@example.invalid', state, challenge: proof.challenge, locale: 'he' })).status, 200);
      const target = await verifyMail(previous);
      assert.equal(target.searchParams.get('state'), state);
      const completion = await fetch(`${webBase}${target.pathname}${target.search}`, { redirect: 'manual' });
      assert.equal(completion.status, 303);
      assert.equal(completion.headers.get('location'), '/auth/complete/view');
      const cookie = completion.headers.get('set-cookie').split(';')[0];
      const view = await fetch(`${webBase}/auth/complete/view`, { headers: { cookie } });
      const html = await view.text();
      assert.ok(html.includes('lang="en" dir="ltr"'));
      const csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1];
      assert.ok(csrf);
      const opened = await fetch(`${webBase}/auth/complete/open`, { method: 'POST', redirect: 'manual',
        headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf }) });
      assert.equal(opened.status, 303);
      const native = new URL(opened.headers.get('location'));
      assert.equal(native.protocol, 'vscode:');
      assert.equal(native.hash, '');
      const body = { state, code: native.searchParams.get('code'), verifier: proof.verifier };
      assert.equal((await send('/api/sign-in/redeem', { ...body, verifier: pkce().verifier })).status, 410);
      const concurrent = await Promise.all([send('/api/sign-in/redeem', body), send('/api/sign-in/redeem', body)]);
      assert.deepEqual(concurrent.map(item => item.status).sort(), [200, 410]);
      const session = await concurrent.find(item => item.status === 200).json();
      const user = expect(await request('/user', { token: session.accessToken }), 200);
      uiAdminSession = session;
      uiAdminUser = user;
      assert.equal(user.email, 'product-http@example.invalid');
      assert.equal(await sql(`select count(*) || ':' || sum(delta_tokens) from public.credit_ledger where account_id='${user.id}'`), '1:2000000');
    });
    await check('browser-bound HTTP handoff requires desktop proof, finishes once and reuses its own session', async () => {
      const proof = pkce(), state = randomBytes(32).toString('hex'), previous = mail.length;
      const send = (path, body) => fetch(`${webBase}${path}`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${desktop.access_token}` }, body: JSON.stringify(body) });
      const start = await send('/api/browser/start', { state, challenge: proof.challenge, target: 'account', locale: 'en' });
      assert.equal(start.status, 200);
      const url = new URL((await start.json()).url);
      const bound = await fetch(`${webBase}${url.pathname}${url.search}`, { redirect: 'manual' });
      assert.equal(bound.status, 303);
      const cookie = bound.headers.get('set-cookie').split(';')[0];
      const view = await (await fetch(`${webBase}/auth/browser/view`, { headers: { cookie } })).text();
      const csrf = view.match(/name="csrf" value="([^"]+)"/)?.[1];
      const native = new URL(view.match(/href="(vscode:[^"]+)"/)[1].replaceAll('&amp;', '&'));
      const body = { state, code: native.searchParams.get('code'), verifier: proof.verifier };
      assert.equal((await send('/api/browser/inspect', { ...body, verifier: pkce().verifier })).status, 410);
      const inspected = await send('/api/browser/inspect', body);
      assert.equal(inspected.status, 200);
      assert.ok(view.includes((await inspected.json()).number));
      const concurrent = await Promise.all([send('/api/browser/confirm', { ...body, approved: true }), send('/api/browser/confirm', { ...body, approved: true })]);
      assert.deepEqual(concurrent.map(value => value.status).sort(), [200, 410]);
      assert.deepEqual(await (await fetch(`${webBase}/auth/browser/status`, { headers: { cookie } })).json(), { phase: 'ready' });
      const finish = () => fetch(`${webBase}/auth/browser/finish`, { method: 'POST', redirect: 'manual',
        headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf }) });
      const results = await Promise.all([finish(), finish()]);
      assert.deepEqual(results.map(value => value.status).sort(), [303, 410]);
      const finished = results.find(value => value.status === 303);
      assert.equal(finished.headers.get('location'), '/account');
      const browserCookie = finished.headers.getSetCookie().find(value => value.startsWith('__Host-editorlm-session=')).split(';')[0];
      usageBrowserCookie = browserCookie;
      const second = await send('/api/browser/start', { state: randomBytes(32).toString('hex'), challenge: proof.challenge, target: 'account', locale: 'en' });
      const secondUrl = new URL((await second.json()).url);
      const reused = await fetch(`${webBase}${secondUrl.pathname}${secondUrl.search}`, { headers: { cookie: browserCookie }, redirect: 'manual' });
      assert.equal(reused.status, 303);
      assert.equal(reused.headers.get('location'), '/account');
      const account = await fetch(`${webBase}/account`, { headers: { cookie: browserCookie } });
      assert.equal(account.status, 200);
      const accountHtml = await account.text();
      assert.ok(accountHtml.includes('2,000,000'));
      assert.ok(accountHtml.includes('account-contract@example.invalid'));
      assert.ok(!accountHtml.includes('product-http@example.invalid'));
      assert.ok(!accountHtml.includes(desktop.access_token));
      const accountCsrf = accountHtml.match(/name="csrf" value="([^"]+)"/)[1];
      const action = accountHtml.match(/name="action_id" value="([^"]+)"/)[1];
      const credit = await fetch(`${webBase}/account/request-credit`, { method: 'POST', redirect: 'manual',
        headers: { origin, cookie: browserCookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrf: accountCsrf, action_id: action }) });
      assert.equal(credit.status, 303);
      assert.equal(await sql(`select count(*) from public.editorlm_credit_requests where account_id='${desktop.user.id}' and status='pending'`), '1');
      const pendingAccount = await (await fetch(`${webBase}/account`, { headers: { cookie: browserCookie } })).text();
      assert.ok(pendingAccount.includes('Your request for more tokens is pending.'));
      assert.equal(mail.length, previous);
      // Browser handoff must not rotate or invalidate the desktop session.
      desktop = expect(await refreshDesktop(desktop.refresh_token), 200);
      expect(await request('/user', { token: desktop.access_token }), 200);
    });
    await check('actual PostgREST validates signatures and denies direct table and admin access', async () => {
      const call = (path, token, body = {}) => fetch(`${restBase}${path}`, { method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const overview = await call('/rpc/get_editorlm_account_overview', desktop.access_token);
      assert.equal(overview.status, 200);
      assert.equal((await overview.json()).allowance_tokens, 2000000);
      const parts = desktop.access_token.split('.');
      parts[1] = b64(JSON.stringify({ ...claims(desktop.access_token), role: 'service_role', aal: 'aal2' }));
      assert.equal((await call('/rpc/get_editorlm_account_overview', parts.join('.'))).status, 401);
      assert.equal((await call('/rpc/admin_lookup_editorlm_account', desktop.access_token, { p_query: desktop.user.id })).status, 400);
      assert.equal((await call('/embedding_entitlements', desktop.access_token, { account_id: desktop.user.id, allowance_tokens: 999999999 })).status, 403);
    });
    await check('usage details render unknown provider usage through real Auth, PostgREST and the account page', async () => {
      const id = randomUUID();
      await sql(`begin; set local role service_role; set local "request.jwt.claims"='{"role":"service_role"}';
        do $$ declare reservation jsonb; begin
          reservation := public.reserve_embedding_request('${desktop.user.id}', '${id}', 100, 1, '${'a'.repeat(64)}');
          perform public.begin_embedding_dispatch('${desktop.user.id}', '${id}', (reservation->>'attempt_id')::uuid);
          perform public.complete_embedding_request('${desktop.user.id}', '${id}', (reservation->>'attempt_id')::uuid, null, 'unknown');
        end $$; commit;`);
      const response = await page('/account/usage', usageBrowserCookie);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes('Provider usage not reported'));
      assert.ok(html.includes('No charge'));
      assert.ok(html.includes('Estimated provider cost'));
      assert.ok(html.includes('USD 0.000013'));
      assert.ok(!html.includes(desktop.access_token));
      assert.equal(await sql(`select used_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`), '0');
      const denied = await page('/account/usage?account_id=' + uiAdminUser.id, usageBrowserCookie);
      assert.equal(denied.status, 400);
    });
    await check('admin pages require real MFA and concurrent manual grants post once with their audit', async () => {
      uiAdminCookie = await openBrowser(uiAdminSession.accessToken, 'admin');
      assert.equal((await page('/admin', uiAdminCookie)).status, 403);
      // Operator bootstrap in this disposable fixture; never infer admin from email.
      await sql(`insert into public.editorlm_admins(account_id) values ('${uiAdminUser.id}')`);
      const admin = await page('/admin', uiAdminCookie);
      assert.equal(admin.status, 303);
      assert.equal(admin.headers.get('location'), '/admin/mfa');
      uiAdminCsrf = fields(await (await page('/admin/mfa', uiAdminCookie)).text()).csrf;
      assert.ok(uiAdminCsrf);
      const premature = await form('/admin/lookup', uiAdminCookie, { csrf: uiAdminCsrf, query: desktop.user.id });
      assert.equal(premature.status, 303);
      assert.equal(premature.headers.get('location'), '/admin/mfa');
      const enrolled = await form('/admin/mfa/enroll', uiAdminCookie, { csrf: uiAdminCsrf });
      assert.equal(enrolled.status, 303, 'real MFA enrollment, including the large SVG, must succeed');
      const setup = await page('/admin/mfa', uiAdminCookie);
      const setupHtml = await setup.text();
      assert.ok(setupHtml.includes('data:image/svg+xml;base64,'));
      const qrImage = setupHtml.match(/src="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)"/)?.[1];
      const renderedSvg = Buffer.from(qrImage || '', 'base64').toString('utf8');
      assert.ok(renderedSvg.length > 128 * 1024 && renderedSvg.includes('<svg'), 'large provider SVG survives encrypted storage and renders as an image');
      assert.ok(setup.headers.get('cache-control').includes('no-store'));
      const secret = setupHtml.match(/class="mfa-secret"[^>]*>([A-Z2-7]+)</)?.[1];
      assert.ok(secret, 'real provider enrollment secret is rendered only on protected setup page');
      const verified = await form('/admin/mfa/verify', uiAdminCookie, { ...fields(setupHtml), code: totp(secret) });
      assert.equal(verified.status, 303);
      assert.equal(verified.headers.get('location'), '/admin');
      assert.equal((await page('/admin', uiAdminCookie)).status, 200);
      const lookup = await form('/admin/lookup', uiAdminCookie, { csrf: uiAdminCsrf, query: desktop.user.id });
      assert.equal(lookup.status, 200);
      const lookupHtml = await lookup.text();
      assert.ok(lookupHtml.includes('account-contract@example.invalid'));
      const change = { ...fields(lookupHtml), action: 'add_credit', amount: '100', reason: 'Synthetic approved grant' };
      const grants = await Promise.all([form('/admin/action', uiAdminCookie, change), form('/admin/action', uiAdminCookie, change)]);
      assert.deepEqual(grants.map(value => value.status), [200, 200]);
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`), '2000100');
      assert.equal(await sql(`select count(*) from public.credit_ledger where operation_key='admin:${change.action_id}'`), '1');
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='admin:${change.action_id}'`), '1');
      assert.equal(await sql(`select count(*) from public.editorlm_credit_requests where account_id='${desktop.user.id}' and status='pending'`), '0');
      await sql(`update public.editorlm_admins set enabled=false where account_id='${uiAdminUser.id}'`);
      assert.equal((await page('/admin', uiAdminCookie)).status, 403);
      assert.equal((await form('/admin/action', uiAdminCookie, { ...change, action_id: randomUUID() })).status, 403);
      await sql(`update public.editorlm_admins set enabled=true where account_id='${uiAdminUser.id}'`);
    });
    await check('admin token removal and account or skill pauses preserve independent balances', async () => {
      const change = { csrf: uiAdminCsrf, account_id: desktop.user.id, action_id: randomUUID(), action: 'remove_credit',
        amount: '50', reason: 'Synthetic approved removal', confirmation: '' };
      assert.equal((await form('/admin/action', uiAdminCookie, change)).status, 200);
      assert.equal((await form('/admin/action', uiAdminCookie, change)).status, 200);
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`), '2000050');
      for (const action of ['disable_skills', 'enable_skills', 'suspend', 'reactivate']) {
        assert.equal((await form('/admin/action', uiAdminCookie, { ...change, action_id: randomUUID(), action, amount: '' })).status, 200);
        const expected = action === 'suspend' ? 'suspended' : 'active';
        assert.equal(await sql(`select status from public.editorlm_accounts where id='${desktop.user.id}'`), expected);
        assert.equal(await sql(`select enabled from public.skill_entitlements where account_id='${desktop.user.id}'`), action === 'disable_skills' ? 'f' : 't');
        assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`), '2000050');
      }
    });
    await check('account closure UI requires consent, cancels once and records only real Auth deletion', async () => {
      const proof = pkce();
      const closing = expect(await exchange(await emailCode('closure-http@example.invalid', proof), proof.verifier), 200);
      const cookie = await openBrowser(closing.access_token);
      const html = await (await page('/account/close', cookie)).text();
      assert.ok(html.includes('type="checkbox" name="confirm" value="yes" required'));
      const approval = { ...fields(html), confirm: 'yes' };
      assert.equal((await form('/account/close', cookie, { ...approval, confirm: 'no' })).status, 403);
      assert.equal((await form('/account/close', cookie, { ...approval, balance: '1999999' })).status, 409);
      const responses = await Promise.all([form('/account/close', cookie, approval), form('/account/close', cookie, approval)]);
      assert.deepEqual(responses.map(value => value.status), [200, 200]);
      assert.ok((await responses[0].text()).includes('operator still needs to remove the sign-in identity'));
      assert.equal(await sql(`select allowance_tokens || ':' || used_tokens || ':' || reserved_tokens from public.embedding_entitlements where account_id='${closing.user.id}'`), '0:0:0');
      assert.equal(await sql(`select count(*) from public.credit_ledger where operation_key='account-closure:${closing.user.id}'`), '1');
      const resume = await (await page('/account/close', cookie)).text();
      assert.ok(resume.includes('Account closed'));
      assert.ok(!resume.includes('name="action_id"'));
      const cleanup = { csrf: uiAdminCsrf, account_id: closing.user.id, action_id: randomUUID(), action: 'record_auth_cleanup',
        amount: '', reason: 'Synthetic operator Auth cleanup', confirmation: closing.user.id };
      assert.equal((await form('/admin/action', uiAdminCookie, { ...cleanup, confirmation: desktop.user.id })).status, 400);
      assert.equal((await form('/admin/action', uiAdminCookie, cleanup)).status, 400);
      assert.ok(Number(await sql(`select count(*) from editorlm_web.records where account_id='${closing.user.id}'`)) > 0);
      // This is the approved operator step, using the actual local Auth API,
      // not a direct mutation of provider-owned Auth tables.
      expect(await request(`/admin/users/${closing.user.id}`, { method: 'DELETE', token: testAdminToken() }), 200);
      assert.equal((await form('/admin/action', uiAdminCookie, cleanup)).status, 200);
      assert.equal((await form('/admin/action', uiAdminCookie, cleanup)).status, 200);
      assert.equal(await sql(`select auth_cleanup_pending from public.editorlm_account_closures where account_id='${closing.user.id}'`), 'f');
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='auth-cleanup:${cleanup.action_id}'`), '1');
      assert.equal(await sql(`select count(*) from editorlm_web.records where account_id='${closing.user.id}'`), '0');
      const signedOutPage = await page('/account', cookie);
      assert.equal(signedOutPage.status, 303);
      assert.equal(signedOutPage.headers.get('location'), '/sign-in');
      expect(await request('/user', { token: desktop.access_token }), 200);
    });
    await check('offer administration creates random group codes once, lists usage and revokes with real MFA and SQL', async () => {
      const decode = value => value.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
      const review = async draft => {
        const response = await form('/admin/plans/preview', uiAdminCookie, { csrf: uiAdminCsrf, action_id: randomUUID(), reason: 'Synthetic offer setup', ...draft });
        assert.equal(response.status, 200);
        return Object.fromEntries(Object.entries(fields(await response.text())).map(([key, value]) => [key, decode(value)]));
      };
      const track = randomUUID(), plan = randomUUID();
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, await review({ action: 'track', id: track, name: 'Offers track', public: 'true', active: 'true', expected_revision: '0' }))).status, 303);
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, await review({ action: 'plan', id: plan, track_id: track, name: 'Offers trial', kind: 'trial', tokens: '500000',
        duration_unit: 'month', duration_count: '1', capability_ids: '', public: 'false', active: 'true', expected_revision: '0' }))).status, 303);
      assert.equal((await page('/admin/offers', usageBrowserCookie)).status, 403);
      const expires = new Date(Date.now() + 86400000).toISOString();
      const approved = await review({ action: 'group', name: 'Researchers group', plan_id: plan, expires_at: expires, max_redemptions: '2' });
      const code = JSON.parse(approved.payload).code;
      assert.match(code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
      const created = await Promise.all([form('/admin/plans/apply', uiAdminCookie, approved), form('/admin/plans/apply', uiAdminCookie, approved)]);
      assert.deepEqual(created.map(value => value.status), [200, 200]);
      for (const response of created) assert.ok((await response.text()).includes('group=' + code));
      assert.equal(await sql(`select count(*) from public.editorlm_trial_groups where id='${approved.action_id}'`), '1');
      const expectedHash = createHash('sha256').update('editorlm-trial-group-v1\0' + code).digest('hex');
      assert.equal(await sql(`select code_hash from public.editorlm_trial_groups where id='${approved.action_id}'`), expectedHash);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='billing:${approved.action_id}'`), '1');
      const list = await page('/admin/offers', uiAdminCookie);
      assert.equal(list.status, 200);
      const inventory = await list.text();
      assert.ok(inventory.includes('Researchers group'));
      assert.ok(!inventory.includes(code) && !inventory.includes(expectedHash));
      const invitation = await review({ action: 'invitation', email: 'Offer.Recipient+Test@Example.invalid', plan_id: plan, expires_at: expires });
      const invited = await form('/admin/plans/apply', uiAdminCookie, invitation);
      assert.equal(invited.status, 200);
      assert.ok((await invited.text()).includes('No email was sent'));
      assert.equal(await sql(`select email from public.editorlm_trial_invitations where id='${invitation.action_id}'`), 'offer.recipient+test@example.invalid');
      const revoke = await review({ action: 'revoke_offer', kind: 'group', id: approved.action_id, expected_revision: '1' });
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, revoke)).status, 303);
      assert.equal(await sql(`select (revoked_at is not null)::text||':'||revision from public.editorlm_trial_groups where id='${approved.action_id}'`), 'true:2');
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, revoke)).status, 303);
      assert.equal(await sql(`select revision from public.editorlm_trial_groups where id='${approved.action_id}'`), '2');
    });
    await check('access requests use real user identity and MFA administration without granting tokens', async () => {
      const response = await page('/account/access-request', usageBrowserCookie);
      assert.equal(response.status, 200);
      const approval = fields(await response.text());
      const submitted = await Promise.all([form('/account/access-request', usageBrowserCookie, approval), form('/account/access-request', usageBrowserCookie, approval)]);
      assert.deepEqual(submitted.map(result => result.status), [303,303]);
      assert.ok((await (await page('/account/access-request', usageBrowserCookie)).text()).includes('awaiting review'));
      assert.equal((await page('/admin/requests', usageBrowserCookie)).status, 403);
      const queue = await page('/admin/requests', uiAdminCookie);
      assert.equal(queue.status, 200);
      assert.ok((await queue.text()).includes('account-contract@example.invalid'));
      const plan = await sql("select plan_id from public.editorlm_plan_versions where name='Offers trial'");
      const before = await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`);
      const decode = value => value.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
      const apply = async payload => {
        const preview = await form('/admin/plans/preview', uiAdminCookie, { csrf: uiAdminCsrf, action_id: randomUUID(), reason: 'Requested access decision', ...payload });
        assert.equal(preview.status, 200);
        const reviewed = Object.fromEntries(Object.entries(fields(await preview.text())).map(([key,value]) => [key,decode(value)]));
        return form('/admin/plans/apply', uiAdminCookie, reviewed);
      };
      assert.equal((await apply({ action: 'assign', account_id: desktop.user.id, plan_id: plan, expected_revision: '1' })).status, 303);
      assert.ok((await (await page('/account/access-request', usageBrowserCookie)).text()).includes('request was handled'));
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`), before);
      assert.equal((await form('/account/access-request', usageBrowserCookie, approval)).status, 303);
      assert.equal(await sql(`select count(*) from public.editorlm_trial_access_requests where account_id='${desktop.user.id}'`), '1');
      const again = fields(await (await page('/account/access-request', usageBrowserCookie)).text());
      assert.equal((await form('/account/access-request', usageBrowserCookie, again)).status, 303);
      assert.equal((await apply({ action: 'close_request', request_id: again.action_id })).status, 303);
      assert.ok((await (await page('/account/access-request', usageBrowserCookie)).text()).includes('closed without an extension'));
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${desktop.user.id}'`), before);
    });
    // Retain the real MFA browser session for cutover after legacy-flow checks.
    enableTrialsThroughAdmin = async () => {
      const decode = value => value.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
      const review = async draft => {
        const response = await form('/admin/plans/preview', uiAdminCookie, {
          csrf: uiAdminCsrf, action_id: randomUUID(), reason: 'Verified local trial cutover', ...draft,
        });
        assert.equal(response.status, 200);
        return Object.fromEntries(Object.entries(fields(await response.text())).map(([key, value]) => [key, decode(value)]));
      };
      const state = () => sql("select web_trial_mode::text||':'||legacy_entitlement_fallback_enabled from public.embedding_service_config where singleton");
      const credit = () => sql("select count(*)::text||':'||coalesce(sum(delta_tokens),0) from public.credit_ledger");
      assert.equal(await state(), 'false:true');
      assert.equal((await page('/sign-in', '')).status, 503);
      const beforeCredit = await credit();
      const approval = await review({ action: 'enable_trials', terms_version: 'terms-v1', privacy_version: 'privacy-v1' });
      assert.equal((await form('/admin/plans/apply', '', approval)).status, 401);
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, { ...approval, csrf: 'wrong' })).status, 403);
      const premature = await form('/admin/plans/apply', uiAdminCookie, approval);
      assert.equal(premature.status, 400);
      assert.ok((await premature.text()).includes('temporary access exception'));
      assert.equal(await state(), 'false:true');
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='billing:${approval.action_id}'`), '0');
      const fallback = await review({ action: 'fallback', enabled: 'false' });
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, fallback)).status, 303);
      const changed = { ...approval, payload: JSON.stringify({ terms_version: 'invented-version', privacy_version: 'privacy-v1' }) };
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, changed)).status, 400);
      assert.equal(await state(), 'false:false');
      const concurrent = await Promise.all([form('/admin/plans/apply', uiAdminCookie, approval), form('/admin/plans/apply', uiAdminCookie, approval)]);
      assert.deepEqual(concurrent.map(response => response.status), [303,303]);
      assert.equal(await state(), 'true:false');
      assert.equal(await credit(), beforeCredit);
      const receipt = JSON.parse(await sql(`select json_build_object('count',count(*),'actor',min(actor_id::text),'result',min(result))
        from public.editorlm_admin_audit where operation_key='billing:${approval.action_id}'`));
      assert.equal(receipt.count, 1);
      assert.equal(receipt.actor, uiAdminUser.id);
      assert.deepEqual(JSON.parse(receipt.result), { web_trial_mode: true, terms_version: 'terms-v1', privacy_version: 'privacy-v1' });
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, approval)).status, 303);
      const opened = await page('/sign-in', '');
      assert.equal(opened.status, 303);
      assert.equal(opened.headers.get('location'), '/auth/website');
      const signinCookie = opened.headers.get('set-cookie').split(';')[0];
      const signinForm = await page('/auth/website', signinCookie);
      assert.equal(signinForm.status, 200);
      assert.ok((await signinForm.text()).includes('cf-turnstile'));
      const restore = await review({ action: 'fallback', enabled: 'true' });
      assert.equal((await form('/admin/plans/apply', uiAdminCookie, restore)).status, 400);
      assert.equal(await state(), 'true:false');
    };
  });
  await check('browser session can enroll and verify real MFA for admin SQL', async () => {
    const factor = expect(await request('/factors', { token: browser.access_token, method: 'POST', body: { factor_type: 'totp', friendly_name: 'Local contract factor', issuer: 'EditorLM test' } }), 200);
    const challenge = expect(await request(`/factors/${factor.id}/challenge`, { token: browser.access_token, method: 'POST', body: {} }), 200);
    const elevated = expect(await request(`/factors/${factor.id}/verify`, { token: browser.access_token, method: 'POST', body: { challenge_id: challenge.id, code: totp(factor.totp.secret) } }), 200);
    assert.equal(claims(elevated.access_token).aal, 'aal2');
    assert.equal(claims(elevated.access_token).session_id, claims(browser.access_token).session_id);
    browser = elevated;
    await sql(`insert into public.editorlm_admins(account_id) values ('${desktop.user.id}')`);
    const jwt = JSON.stringify(claims(browser.access_token)).replaceAll("'", "''");
    const result = JSON.parse(await sql(`begin; set local role authenticated; set local "request.jwt.claims"='${jwt}'; select public.admin_lookup_editorlm_account('${desktop.user.id}'); commit;`));
    assert.equal(result.id, desktop.user.id);
    const restAdmin = await fetch(`${restBase}/rpc/admin_lookup_editorlm_account`, { method: 'POST',
      headers: { authorization: `Bearer ${browser.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_query: desktop.user.id }) });
    assert.equal(restAdmin.status, 200);
    assert.equal((await restAdmin.json()).id, desktop.user.id);
    browser = expect(await oauth({ grant_type: 'refresh_token', refresh_token: browser.refresh_token }), 200);
    assert.equal(claims(browser.access_token).aal, 'aal2');
  });
  await check('deployment smoke uses a separate non-admin identity and revokes only its own session', async () => {
    const email = 'deployment-smoke@example.invalid', password = randomBytes(32).toString('base64url');
    const user = expect(await request('/admin/users', { method: 'POST', token: testAdminToken(),
      body: { email, password, email_confirm: true } }), 200);
    // Use a fresh, same-account sentinel. The earlier MFA test invalidated the
    // earlier test account's AAL1 desktop session; it is not a live sentinel.
    const sentinel = expect(await request('/token?grant_type=password', { method: 'POST', body: { email, password } }), 200);
    expect(await request('/user', { token: sentinel.access_token }), 200);
    for (const admin of [false, true]) {
      if (admin) await sql(`insert into public.editorlm_admins(account_id) values ('${user.id}')`);
      await new Promise((accept, reject) => {
        const probe = spawn(python, ['gateway/account-service/live_auth_probe.py'], { cwd: root, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
        let error = '';
        const timer = setTimeout(() => probe.kill(), 30000);
        probe.stderr.on('data', data => error += data);
        probe.once('error', err => { clearTimeout(timer); reject(err); });
        probe.once('close', code => { clearTimeout(timer); code === 0 ? accept() : reject(new Error(error || 'Local smoke identity probe failed')); });
        probe.stdin.on('error', () => {});
        probe.stdin.end(JSON.stringify({ smoke_identity_only: true, auth_url: base, rest_url: restBase,
          email, password, user_id: user.id, expect_admin_denied: admin,
          dsn: `postgresql://${webRole}@127.0.0.1:${pgPort}/${database}?sslmode=disable` }));
      });
      assert.equal(await sql(`select count(*) from auth.sessions where user_id='${user.id}'`), '1');
      assert.equal(await sql(`select count(*) || ':' || sum(delta_tokens) from public.credit_ledger where account_id='${user.id}'`), '1:2000000');
      expect(await request('/user', { token: sentinel.access_token }), 200);
    }
  });
  await check('verified website identity activates one trial through the restricted role and outlives bootstrap logout', async () => {
    const operator = expect(await request('/admin/users', { method: 'POST', token: testAdminToken(),
      body: { email: 'trial-operator@example.invalid', password: randomBytes(32).toString('base64url'), email_confirm: true } }), 200);
    const track = randomUUID(), plan = randomUUID();
    await sql(`insert into public.editorlm_admins(account_id) values('${operator.id}');
      update public.embedding_service_config set signup_enabled=true,grants_enabled=true,legacy_entitlement_fallback_enabled=true;
      begin; set local role authenticated; set local "request.jwt.claims"='${JSON.stringify({ sub: operator.id, role: 'authenticated', aal: 'aal2' })}';
      select public.admin_put_editorlm_track('${track}','Trial fixture',true,true,0,'${randomUUID()}','fixture');
      select public.admin_put_editorlm_plan('${plan}','${track}','Web trial','trial',500000,'month',1,array[]::text[],true,true,0,'${randomUUID()}','fixture');
      select public.admin_set_editorlm_default_trial('${plan}','${randomUUID()}','fixture'); commit;`);
    await check('website cutover uses real MFA, audited SQL, fixed legal versions and one concurrent operation', enableTrialsThroughAdmin);
    const email = 'web-trial@example.invalid', password = randomBytes(32).toString('base64url');
    const user = expect(await request('/admin/users', { method: 'POST', token: testAdminToken(), body: { email, password, email_confirm: true } }), 200);
    assert.equal(await sql(`select status||':'||allowance_tokens from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id where a.id='${user.id}'`), 'invited:0');
    const session = expect(await request('/token?grant_type=password', { method: 'POST', body: { email, password } }), 200);
    await new Promise((accept, reject) => {
      const probe = spawn(python, ['gateway/account-service/live_auth_probe.py'], { cwd: root, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      let error = '';
      const timer = setTimeout(() => probe.kill(), 30000);
      probe.stderr.on('data', data => error += data);
      probe.once('error', err => { clearTimeout(timer); reject(err); });
      probe.once('close', code => { clearTimeout(timer); code === 0 ? accept() : reject(new Error(error || 'Local trial activation probe failed')); });
      probe.stdin.on('error', () => {});
      probe.stdin.end(JSON.stringify({ trial_activation_only: true, auth_url: base, web_origin: origin,
        client_id: client.client_id, client_secret: client.client_secret, desktop_access: session.access_token,
        trial_identity_key: trialIdentityKey,
        dsn: `postgresql://${webRole}@127.0.0.1:${pgPort}/${database}?sslmode=disable` }));
    });
    assert.equal(await sql(`select count(*)||':'||sum(delta_tokens) from public.credit_ledger where account_id='${user.id}'`), '1:500000');
    assert.equal(await sql(`select count(*) from public.editorlm_trial_activations where account_id='${user.id}'`), '1');
  });
  const page = (path, cookie = '') => fetch(accountWebBase + path, { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const form = (path, cookie, values) => fetch(accountWebBase + path, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) });
  const post = (path, body) => fetch(accountWebBase + path, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await check('standalone website email, browser-bound PKCE, consent and concurrent trial activation use real Auth/SMTP/HTTP/SQL; human verdict is a local fixture', async () => {
    const email = 'standalone-website@example.invalid';
    const start = await page('/sign-in?locale=he');
    assert.equal(start.status, 303);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const html = await (await page('/auth/website', cookie)).text();
    const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
    const previous = mail.length;
    assert.equal((await form('/auth/website/send', cookie, { csrf, email, group: '', 'cf-turnstile-response': 'local-human-fixture-' + randomUUID() })).status, 303);
    const target = await verifyMail(previous);
    assert.equal(target.pathname, '/auth/website-complete');
    const userId = await sql(`select id from auth.users where email='${email}'`);
    assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${userId}'`), '0');
    assert.equal((await page(target.pathname + target.search)).status, 410);
    assert.equal((await page(target.pathname + target.search, cookie)).status, 303);
    const finishes = await Promise.all([form('/auth/website/finish', cookie, { csrf }), form('/auth/website/finish', cookie, { csrf })]);
    assert.deepEqual(finishes.map(value => value.status).sort(), [303, 410]);
    const browserCookie = finishes.find(value => value.status === 303).headers.getSetCookie().find(value => value.startsWith('__Host-editorlm-session=')).split(';')[0];
    standaloneBrowserCookie = browserCookie;
    standaloneUserId = userId;
    const trial = await (await page('/register/trial', browserCookie)).text();
    assert.ok(trial.includes('500,000'));
    assert.ok(trial.includes('https://editorlm.com/terms/v1'));
    const consent = { csrf: trial.match(/name="csrf" value="([^"]+)"/)[1], review_id: trial.match(/name="review_id" value="([^"]+)"/)[1], selection: 'default', consent: 'yes' };
    const activations = await Promise.all([form('/register/trial', browserCookie, consent), form('/register/trial', browserCookie, consent)]);
    assert.deepEqual(activations.map(value => value.status), [303, 303]);
    assert.equal(await sql(`select count(*)||':'||sum(delta_tokens) from public.credit_ledger where account_id='${userId}'`), '1:500000');
    assert.equal(await sql(`select terms_version||':'||privacy_version from public.editorlm_trial_activations where account_id='${userId}'`), 'terms-v1:privacy-v1');
    assert.ok((await (await page('/register/trial', browserCookie)).text()).includes('Your trial is active'));
    assert.equal((await page('/account', browserCookie)).status, 200);
    assert.equal(await sql(`select count(*) from auth.sessions where user_id='${userId}'`), '1');
    const old = await fetch(accountWebBase + '/api/sign-in/start', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, state: randomBytes(32).toString('hex'), challenge: pkce().challenge }) });
    assert.equal(old.status, 410);
    assert.equal(mail.length, previous + 1);
  });
  await check('verified website owner explicitly approves one trial transfer without new credit or a restarted period', async () => {
    const operator = await sql("select id from auth.users where email='trial-operator@example.invalid'");
    const track = randomUUID(), target = randomUUID();
    const old = JSON.parse(await sql(`select to_jsonb(a) from public.editorlm_plan_assignments a where account_id='${standaloneUserId}'`));
    const balance = await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${standaloneUserId}'`);
    await sql(`begin; set local role authenticated; set local "request.jwt.claims"='${JSON.stringify({ sub: operator, role: 'authenticated', aal: 'aal2' })}';
      select public.admin_put_editorlm_track('${track}','Transfer fixture',false,true,0,'${randomUUID()}','fixture');
      select public.admin_put_editorlm_plan('${target}','${track}','Medical transfer','trial',900000,'month',2,array['medical.il-disability'],false,true,0,'${randomUUID()}','fixture');
      select public.admin_create_editorlm_trial_invitation('standalone-website@example.invalid','${target}',now()+interval '1 day','${randomUUID()}','Requested transfer'); commit;
      update editorlm_web.records set expires_at=now()-interval '1 second' where purpose='website_trial' and account_id='${standaloneUserId}'`);
    const page = () => fetch(accountWebBase + '/register/trial', { headers: { cookie: standaloneBrowserCookie }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const response = await page(); assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('Approve plan change') && html.includes('no new grant is added') && html.includes('Medical transfer'));
    const fields = { csrf: html.match(/name="csrf" value="([^"]+)"/)[1], review_id: html.match(/name="review_id" value="([^"]+)"/)[1], selection: 'invitation', consent: 'yes' };
    const submit = values => fetch(accountWebBase + '/register/trial', { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { origin, cookie: standaloneBrowserCookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) });
    assert.equal((await submit({ ...fields, consent: 'no' })).status, 503);
    assert.equal(await sql(`select plan_id from public.editorlm_plan_assignments where account_id='${standaloneUserId}'`), old.plan_id);
    const moved = await Promise.all([submit(fields), submit(fields)]);
    assert.deepEqual(moved.map(result => result.status), [303, 303]);
    const current = JSON.parse(await sql(`select to_jsonb(a) from public.editorlm_plan_assignments a where account_id='${standaloneUserId}'`));
    assert.equal(current.plan_id, target);
    assert.equal(current.id, old.id); assert.equal(current.starts_at, old.starts_at); assert.equal(current.ends_at, old.ends_at);
    assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${standaloneUserId}'`), balance);
    assert.equal(await sql(`select count(*) from editorlm_private.trial_transfers where account_id='${standaloneUserId}'`), '1');
    assert.ok((await (await page()).text()).includes('Your plan changed'));
  });
  await check('browser-approved desktop PKCE redeems once, refreshes independently and survives browser logout', async () => {
    const proof = pkce(), state = randomBytes(32).toString('hex');
    const start = await post('/api/desktop/start', { state, challenge: proof.challenge, locale: 'he',
      callback_uri: 'vscode://editorlm.editorlm/auth-callback?windowId=7' });
    assert.equal(start.status, 200);
    const link = new URL((await start.json()).url);
    const bound = await page(link.pathname + link.search, standaloneBrowserCookie);
    assert.equal(bound.status, 303);
    const candidate = bound.headers.get('set-cookie').split(';')[0];
    const both = standaloneBrowserCookie + '; ' + candidate;
    const view = await page('/auth/connect/view', both);
    assert.equal(view.status, 200);
    const html = await view.text();
    assert.ok(html.includes('standalone-website@example.invalid'));
    const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
    const confirmed = await form('/auth/connect/confirm', both, { csrf });
    assert.equal(confirmed.status, 303);
    const handoff = new URL(confirmed.headers.get('location'), origin);
    assert.equal(handoff.pathname, '/auth/connect/complete');
    const handoffPage = await page(handoff.pathname, both);
    assert.equal(handoffPage.status, 200);
    assert.ok((await handoffPage.text()).includes('Close this tab'));
    const native = new URL(decodeURIComponent(handoff.hash.slice(1)));
    assert.equal(native.protocol, 'vscode:');
    assert.equal(native.hostname, 'editorlm.editorlm');
    assert.equal(native.pathname, '/auth-callback');
    assert.equal(native.searchParams.get('windowId'), '7');
    const exchangeBody = { state, code: native.searchParams.get('code'), verifier: proof.verifier };
    assert.equal((await post('/api/desktop/redeem', { ...exchangeBody, verifier: pkce().verifier })).status, 410);
    const exchanges = await Promise.all([post('/api/desktop/redeem', exchangeBody), post('/api/desktop/redeem', exchangeBody)]);
    assert.deepEqual(exchanges.map(value => value.status).sort(), [200, 410]);
    const session = await exchanges.find(value => value.status === 200).json();
    assert.equal(session.refreshKind, 'account-oauth');
    assert.equal(session.userId, standaloneUserId);
    expect(await request('/user', { token: session.accessToken }), 200);
    assert.equal(await sql(`select count(*) from auth.sessions where user_id='${standaloneUserId}'`), '2');
    const renewed = await post('/api/desktop/refresh', { refresh_token: session.refreshToken, user_id: session.userId });
    assert.equal(renewed.status, 200);
    const tokens = await renewed.json();
    assert.equal((await page('/account', standaloneBrowserCookie)).status, 200);
    const signedOut = await form('/account/sign-out', standaloneBrowserCookie, { csrf });
    assert.equal(signedOut.status, 303);
    assert.equal(signedOut.headers.get('location'), '/sign-in');
    const afterLogout = await post('/api/desktop/refresh', { refresh_token: tokens.refresh_token, user_id: session.userId });
    assert.equal(afterLogout.status, 200);
    const final = await afterLogout.json();
    expect(await request('/user', { token: final.access_token }), 200);
    expect(await request('/logout?scope=local', { method: 'POST', token: final.access_token }), 204);
    assert.equal((await post('/api/desktop/refresh', { refresh_token: final.refresh_token, user_id: session.userId })).status, 401);
    assert.equal(await sql(`select count(*)||':'||sum(delta_tokens) from public.credit_ledger where account_id='${standaloneUserId}'`), '1:500000');
  });
  console.log(`Supabase Auth contract checks passed: ${assertions}; synthetic users only; no Docker or external mail.`);
}
main().catch(error => {
  if (journey) {
    // Provider messages and assertion values may hold test credentials.
    console.error(error.stack?.match(/(?:test-desktop-registration-(?:journey-flow|controller|client-flow)|registration-client)\.cjs:\d+:\d+/)?.[0] || 'journey');
    process.exitCode = 1;
    return;
  }
  console.error(error.message);
  const location = error.stack?.match(/test-(?:accounts-auth|desktop-registration)\.cjs:\d+:\d+/)?.[0];
  if (location) console.error(location); // Source location only; never request/secret values.
  for (const line of startupLog.split('\n')) {
    try { const record = JSON.parse(line); if (record.level === 'error' && record.error) console.error(String(record.error).replaceAll(jwtSecret, '[test secret]')); } catch {}
  }
  process.exitCode = 1;
}).finally(async () => {
  if (webChild && webChild.exitCode === null) { const closed = once(webChild, 'close'); webChild.kill(); await closed; }
  if (restChild && restChild.exitCode === null) { const closed = once(restChild, 'close'); restChild.kill(); await closed; }
  if (child && child.exitCode === null) { const closed = once(child, 'close'); child.kill(); await closed; }
  for (const socket of sockets) socket.destroy();
  if (smtp) await new Promise(resolve => smtp.close(resolve));
  if (templates) await new Promise(resolve => templates.close(resolve));
  if (created) await sql(`drop database ${database} with (force)`, 'postgres');
  if (webRoleCreated) await sql(`drop role ${webRole}`, 'postgres');
  if (restRoleCreated) await sql(`drop role ${restRole}`, 'postgres');
});
