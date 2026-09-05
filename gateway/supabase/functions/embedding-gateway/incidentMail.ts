// One direct, bounded Resend attempt. No user-supplied recipients, arbitrary
// bodies, runtime SDK downloads, queue, retries or accounting mutations.
type Row = Record<string, unknown>;
type Rpc = (name: string, args: Row) => Promise<unknown>;
type Dependencies = { env: (name: string) => string | undefined; fetch?: typeof fetch; log: (entry: Row) => void };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const email = /^[A-Za-z0-9.!#$%&'*+\/=\?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
const codes = new Set(['provider_usage_unknown', 'usage_exceeds_reservation', 'provider_response_invalid',
  'provider_outcome_unknown', 'recovery_ratio_high', 'recovery_ratio_estimated',
  'absorbed_cost_backstop', 'provider_daily_spend_limit']);
const numericKeys = new Set(['reserved_tokens', 'actual_tokens', 'customer_charged_tokens', 'charged_tokens',
  'measured_recovery_tokens', 'estimated_recovery_tokens', 'limit_basis_points', 'daily_microusd',
  'absorbed_weekly_microusd', 'pending_estimated_microusd', 'candidate_estimated_microusd',
  'daily_limit_microusd', 'absorbed_limit_microusd']);

export function createIncidentNotifier(dependencies: Dependencies) {
  const transport = dependencies.fetch ?? fetch;
  const log = (entry: Row) => { try { dependencies.log({ event: 'editorlm_incident_mail', ...entry }); } catch { /* never affect settlement */ } };
  return async (scope: Row, rpc: Rpc): Promise<void> => {
    let notificationId: string | undefined;
    let outcome: 'accepted' | 'rejected' | 'unknown' = 'unknown';
    try {
      const key = dependencies.env('EDITORLM_ALERT_RESEND_KEY');
      const from = dependencies.env('EDITORLM_ALERT_FROM');
      const to = dependencies.env('EDITORLM_ALERT_RECIPIENT');
      const reply = dependencies.env('EDITORLM_ALERT_REPLY_TO');
      if (!key || !/^re_[A-Za-z0-9_-]{8,200}$/.test(key)
        || ![from, to, reply].every(value => typeof value === 'string' && value.length <= 254 && email.test(value))) {
        log({ status: 'configuration_missing_or_invalid' }); return;
      }
      const claim = object(await rpc('claim_editorlm_incident_mail', scope));
      if (claim.state === 'none') return;
      if (claim.state === 'quota_suppressed') { log({ status: 'quota_suppressed' }); return; }
      if (claim.state !== 'claimed' || typeof claim.notification_id !== 'string' || !uuid.test(claim.notification_id)) throw new Error('invalid_claim');
      notificationId = claim.notification_id;
      const text = renderIncidentMessage(claim.events);
      const result = await transport('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
          'Idempotency-Key': `editorlm-incident/${notificationId}` },
        body: JSON.stringify({ from: `EditorLM <${from}>`, to: [to], reply_to: reply,
          subject: 'EditorLM: an embedding incident needs review', text }),
      });
      if (!result.ok) {
        await result.body?.cancel();
        outcome = [400, 401, 403, 404, 405, 422, 429].includes(result.status) ? 'rejected' : 'unknown';
      } else {
        const received = object(await boundedJson(result));
        if (typeof received.id === 'string' && uuid.test(received.id)) outcome = 'accepted';
      }
    } catch {
      // Do not log response text, exception strings, email addresses or keys.
      log({ status: notificationId ? 'attempt_unknown' : 'claim_unavailable', ...(notificationId ? { notificationId } : {}) });
    } finally {
      if (notificationId) {
        try {
          await rpc('complete_editorlm_incident_mail', { ...scope, p_notification_id: notificationId, p_outcome: outcome });
          log({ notificationId, status: outcome });
        } catch { log({ notificationId, status: 'recording_unavailable' }); }
      }
    }
  };
}

export function renderIncidentMessage(value: unknown): string {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw new Error('invalid_incidents');
  const lines = ['EditorLM recorded an embedding incident.',
    'Review the server incident and reconcile any uncertain provider request.',
    'An alert does not remove credit or impose a daily/weekly usage cap.', ''];
  for (const raw of value) {
    const event = object(raw);
    if (typeof event.code !== 'string' || !codes.has(event.code)
      || !(event.account_id === null || typeof event.account_id === 'string' && uuid.test(event.account_id))
      || typeof event.created_at !== 'string' || event.created_at.length > 40
      || !/^\d{4}-\d{2}-\d{2}T[0-9:.+-]+Z?$/.test(event.created_at) || !Number.isFinite(Date.parse(event.created_at))) throw new Error('invalid_incident');
    lines.push(`Issue: ${event.code}`, `Scope: ${event.account_id ?? 'all accounts'}`, `Time: ${event.created_at}`);
    const metrics = object(event.metrics);
    if (Object.keys(metrics).length > 20) throw new Error('invalid_metrics');
    for (const [key, number] of Object.entries(metrics)) {
      if (key === 'utc_day' && typeof number === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(number)) {
        lines.push(`UTC day: ${number}`); continue;
      }
      if (!numericKeys.has(key) || !(number === null || typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER)) throw new Error('invalid_metrics');
      lines.push(`${key}: ${number === null ? 'unknown / disabled' : number}`);
    }
    lines.push('');
  }
  lines.push('Next: inspect the incident through the authorized database operator connection.',
    'Email acceptance alone does not prove inbox delivery.');
  return lines.join('\n');
}

function object(value: unknown): Row { return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {}; }
async function boundedJson(result: Response): Promise<unknown> {
  const reader = result.body?.getReader();
  if (!reader) throw new Error('empty_response');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > 16_384) { await reader.cancel(); throw new Error('oversized_response'); }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}
