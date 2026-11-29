'use strict';
// Owner-only signing infrastructure proof. No private key or user data is fetched.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { verify } = require('./cloud-release-signature.cjs');
const OWNER = 'MarkmanGilad', OWNER_ID = '83140578', REPO_ID = '1335407330';
const REPO = `${OWNER}/EditorLM`, ENVIRONMENT = 'cloud-releases';
const WORKFLOW = `${REPO}/.github/workflows/cloud-release-signing.yml@refs/heads/cloud-legacy`;
const SUBJECT = `repo:${OWNER}@${OWNER_ID}/EditorLM@${REPO_ID}:environment:${ENVIRONMENT}`;
const fail = code => { throw Error(code); };
const sha = data => crypto.createHash('sha256').update(data).digest('hex');

function authorize(env, payload) {
  if (env.GITHUB_REPOSITORY !== REPO || env.GITHUB_REPOSITORY_ID !== REPO_ID ||
      env.GITHUB_ACTOR !== OWNER || env.GITHUB_ACTOR_ID !== OWNER_ID ||
      env.GITHUB_TRIGGERING_ACTOR !== OWNER || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_REF !== 'refs/heads/cloud-legacy' || env.GITHUB_WORKFLOW_REF !== WORKFLOW) fail('owner_main_dispatch_required');
  const body = JSON.parse(payload.toString('utf8'));
  if (body.purpose !== 'editorlm-signing-infrastructure-proof' || body.releaseId !== 'infra-proof-20261008' ||
      env.RELEASE_ID !== body.releaseId || !/^[a-f0-9]{64}$/.test(env.PAYLOAD_SHA256 || '') ||
      sha(payload) !== env.PAYLOAD_SHA256 || env.SIGNING_CONFIRMATION !== `SIGN ${body.releaseId} ${env.PAYLOAD_SHA256}`) fail('explicit_hash_approval_required');
  return { releaseId: body.releaseId, payloadSha256: sha(payload) };
}
function claimsGuard(claims) {
  if (claims.iss !== 'https://token.actions.githubusercontent.com' || claims.aud !== 'api://AzureADTokenExchange' ||
      claims.sub !== SUBJECT || claims.repository !== REPO || claims.repository_visibility !== 'private' || String(claims.repository_id) !== REPO_ID ||
      String(claims.actor_id) !== OWNER_ID || claims.ref !== 'refs/heads/cloud-legacy' ||
      claims.environment !== ENVIRONMENT || claims.event_name !== 'workflow_dispatch' || claims.workflow_ref !== WORKFLOW) fail('oidc_scope_invalid');
}
async function requestJson(fetcher, url, options, label) {
  const response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) fail(`${label}_http_${response.status}`);
  return response.json();
}
async function credential(env, config, fetcher) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL || '');
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.actions.githubusercontent.com') || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) fail('oidc_request_invalid');
  url.searchParams.set('audience', 'api://AzureADTokenExchange');
  const issued = await requestJson(fetcher, url.toString(), { headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } }, 'github_oidc');
  if (typeof issued.value !== 'string' || issued.value.split('.').length !== 3) fail('oidc_response_invalid');
  const claims = JSON.parse(Buffer.from(issued.value.split('.')[1], 'base64url').toString());
  claimsGuard(claims); // Additional policy checks; Azure verifies the signed JWT against federation.
  const body = new URLSearchParams({ client_id: config.clientId, grant_type: 'client_credentials',
    scope: 'https://vault.azure.net/.default', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: issued.value });
  const exchanged = await requestJson(fetcher, `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() }, 'azure_exchange');
  if (typeof exchanged.access_token !== 'string' || !exchanged.access_token) fail('azure_token_invalid');
  return exchanged.access_token;
}
async function signProof(env, config, payload, fetcher = fetch) {
  const approved = authorize(env, payload);
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(config.clientId || '') || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(config.tenantId || '')) fail('signing_configuration_invalid');
  const keyUrl = new URL(config.keyUri || '');
  if (keyUrl.origin !== 'https://kv-editorlm-release-0066.vault.azure.net' ||
      !/^\/keys\/editorlm-release-signing\/[a-f0-9]{32}$/.test(keyUrl.pathname) || keyUrl.search || keyUrl.hash || keyUrl.username || keyUrl.password) fail('signing_key_scope_invalid');
  const token = await credential(env, config, fetcher);
  const headers = { Authorization: `Bearer ${token}` };
  const details = await requestJson(fetcher, `${keyUrl}?api-version=2025-07-01`, { headers }, 'public_key');
  const k = details.key;
  if (!k || k.kty !== 'EC' || k.crv !== 'P-256' || k.kid !== config.keyUri || k.d || k.k ||
      !Array.isArray(k.key_ops) || !k.key_ops.includes('sign') || details.attributes?.enabled !== true) fail('public_key_invalid');
  const publicKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, format: 'jwk' }).export({ type: 'spki', format: 'pem' });
  const signed = await requestJson(fetcher, `${keyUrl}/sign?api-version=2025-07-01`,
    { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ alg: 'ES256', value: crypto.createHash('sha256').update(payload).digest('base64url') }) }, 'vault_sign');
  if (signed.kid !== config.keyUri || typeof signed.value !== 'string') fail('sign_response_invalid');
  const signature = Buffer.from(signed.value, 'base64url');
  if (!verify({ algorithm: 'ES256', payload: payload.toString('base64'), signature: signature.toString('base64'), publicKey })) fail('remote_signature_invalid');
  const keyId = `editorlm-release-signing-${keyUrl.pathname.split('/').at(-1)}`;
  return { envelope: { payload: payload.toString('base64'), signature: { algorithm: 'ES256', keyId, value: signature.toString('base64') } },
    publicKey, receipt: { ...approved, keyId, signatureVerified: true, privateKeyExported: false, repository: REPO, ref: env.GITHUB_REF } };
}
module.exports = { authorize, claimsGuard, credential, signProof, SUBJECT, WORKFLOW };
if (require.main === module) {
  (async () => {
    const payload = fs.readFileSync(path.join(__dirname, 'cloud-release-signing-proof.json'));
    const config = { clientId: process.env.AZURE_RELEASE_CLIENT_ID, tenantId: process.env.AZURE_RELEASE_TENANT_ID, keyUri: process.env.AZURE_RELEASE_KEY_URI };
    const result = await signProof(process.env, config, payload);
    const directory = path.join(process.env.RUNNER_TEMP, 'editorlm-signing-proof');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(directory, 'signed-proof.json'), JSON.stringify(result.envelope), { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'public-key.pem'), result.publicKey, { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'receipt.json'), JSON.stringify(result.receipt), { mode: 0o600 });
    process.stdout.write(JSON.stringify(result.receipt)+'\n');
  })().catch(() => { process.stderr.write('Signing proof failed; credential diagnostics suppressed.\n'); process.exitCode = 1; });
}