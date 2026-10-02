// Dedicated scheduler entry point. No mail transport, account-web credentials,
// account identifiers or server error bodies are written to output.
const ORIGIN = 'https://kggaqypblwbpttlovtns.supabase.co';
const COUNTS = ['pending_expiry_accounts', 'pending_identity_rows', 'unresolved_expiry_alerts', 'unresolved_identity_alerts'];
class MaintenanceFault extends Error {
  constructor(code) { super(code); this.code = code; }
}
function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new MaintenanceFault('maintenance_response_invalid');
  return value;
}
function health(value) {
  if (!value || typeof value !== 'object' || typeof value.enabled !== 'boolean') throw new MaintenanceFault('maintenance_response_invalid');
  return { enabled: value.enabled, ...Object.fromEntries(COUNTS.map(key => [key, count(value[key])])) };
}
function workerKey(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) {
    throw new MaintenanceFault('maintenance_configuration_invalid');
  }
  try {
    if (JSON.parse(Buffer.from(value.split('.')[1], 'base64url')).role !== 'service_role') throw Error();
  } catch { throw new MaintenanceFault('maintenance_configuration_invalid'); }
  return value;
}
function transport(key, fetcher = fetch) {
  return async (name, args) => {
    if (!['get_editorlm_trial_maintenance_health', 'expire_editorlm_free_allocations', 'cleanup_editorlm_trial_identities'].includes(name)) {
      throw new MaintenanceFault('maintenance_request_invalid');
    }
    try {
      const response = await fetcher(`${ORIGIN}/rest/v1/rpc/${name}`, {
        method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) { await response.body?.cancel(); throw Error(); }
      const text = await response.text();
      if (text.length > 4096) throw Error();
      return JSON.parse(text);
    } catch { throw new MaintenanceFault('maintenance_rpc_unavailable'); }
  };
}
async function maintain(rpc) {
  let state = health(await rpc('get_editorlm_trial_maintenance_health', {}));
  if (!state.enabled) return { status: 'cutover_inactive', ...state };
  let cancelled = 0, removed = 0, failures = 0, batches = 0;
  // Bounded work per hourly run. Each RPC commits independently; an uncertain
  // result is not replayed here. The next run safely resumes committed cleanup.
  while ((state.pending_expiry_accounts || state.pending_identity_rows) && batches < 5) {
    batches++;
    if (state.pending_expiry_accounts) {
      const result = await rpc('expire_editorlm_free_allocations', { p_limit: 100 });
      cancelled = count(cancelled + count(result?.cancelled_tokens));
      failures += count(result?.failed_accounts);
    }
    if (state.pending_identity_rows) removed = count(removed + count(await rpc('cleanup_editorlm_trial_identities', { p_limit: 1000 })));
    state = health(await rpc('get_editorlm_trial_maintenance_health', {}));
    if (!state.enabled) throw new MaintenanceFault('maintenance_configuration_changed');
    if (failures) break;
  }
  const attention = failures || COUNTS.some(key => state[key] > 0);
  return { status: attention ? 'attention_required' : 'healthy', ...state,
    cancelled_tokens: cancelled, removed_identity_rows: removed, failed_accounts: failures, batches };
}
async function run(environment, { fetcher = fetch, output = console.log } = {}) {
  if (environment.EDITORLM_TRIAL_MAINTENANCE_ENABLED !== 'true') {
    output(JSON.stringify({ status: 'disabled' })); return 0;
  }
  try {
    const result = await maintain(transport(workerKey(environment.EDITORLM_TRIAL_MAINTENANCE_KEY), fetcher));
    output(JSON.stringify(result));
    return result.status === 'attention_required' ? 2 : 0;
  } catch (error) {
    output(JSON.stringify({ status: 'failed', code: error instanceof MaintenanceFault ? error.code : 'maintenance_failed' }));
    return 1;
  }
}
if (require.main === module) run(process.env).then(code => { process.exitCode = code; });
module.exports = { maintain, run, health, transport, MaintenanceFault };
