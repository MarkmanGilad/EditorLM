import { createEmbeddingHandler } from "./handler.ts";
import { countTokens } from "./generated/tokenizer.js";
import { parseEmbeddingInput } from "./generated/embeddingInput.js";
import { createIncidentNotifier, renderIncidentMessage } from "./incidentMail.ts";

const model = "text-embedding-3-large";
const requestId = "77000000-0000-4000-8000-000000000001";
const accountId = "77000000-0000-4000-8000-000000000002";
const attemptId = "77000000-0000-4000-8000-000000000003";
const input = { requestId, model, chunks: ["a", "Bonjour le monde"] };
const mailId = "77000000-0000-4000-8000-000000000099";
const mailConfig = { EDITORLM_ALERT_RESEND_KEY: "re_test_only_key", EDITORLM_ALERT_FROM: "alerts@notify.example.invalid",
  EDITORLM_ALERT_RECIPIENT: "owner@example.invalid", EDITORLM_ALERT_REPLY_TO: "support@example.invalid" };
const incident = { code: 'provider_usage_unknown', account_id: accountId, created_at: '2026-09-05T12:00:00+00:00',
  metrics: { reserved_tokens: 4, actual_tokens: null, customer_charged_tokens: 0 } };
type Row = Record<string, any>;
function equal(actual: unknown, expected: unknown) { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
function ok(value: unknown) { if (!value) throw new Error("Assertion failed"); }
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }); }

function fixture(options: Row = {}) {
  const calls: Array<{ name: string; body: Row; authorization: string }> = [];
  const logs: Row[] = [];
  let state: Row = options.previous ?? {};
  let posts = 0;
  const env: Row = { SUPABASE_URL: "https://accounts.example.invalid", SUPABASE_ANON_KEY: "public-test",
    SUPABASE_SERVICE_ROLE_KEY: "worker-test", OPENAI_API_KEY: "provider-test",
    EDITORLM_INPUT_HMAC_ACTIVE_KEY: "v2", EDITORLM_INPUT_HMAC_KEYS: JSON.stringify({ v1: "a".repeat(64), v2: "b".repeat(64) }),
    ...(options.mail ? mailConfig : {}), ...options.env };
  const transport: typeof fetch = async (url, init) => {
    const name = String(url).split("/").at(-1)!;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const authorization = new Headers(init?.headers).get("Authorization") ?? "";
    calls.push({ name, body, authorization });
    if (name === "user") return json({ id: accountId, email_confirmed_at: options.unverified ? null : "2026-09-05" }, options.authStatus ?? 200);
    if (name === "get_current_editorlm_account") return json([{ status: options.accountStatus ?? "active", allowance_tokens: 100, used_tokens: 0, reserved_tokens: 0, model, pricing_version: "test", input_microusd_per_million_tokens: 130000 }]);
    if (name === "get_embedding_request_state") return json(state);
    if (name === "reserve_embedding_request") {
      if (options.reservationError) return json({ error: options.reservationError });
      if (state.state) return json({ state: state.state, should_execute: false });
      state = { state: "reserved", attempt_id: attemptId, fingerprint_key_id: body.p_fingerprint_key_id };
      return json({ ...state, should_execute: true, ...(options.creditMode ? {remaining_credit_units: "999880"} : {}) });
    }
    if (name === "begin_embedding_dispatch") { if (options.dispatch === false) return json(false); state.state = "dispatched"; return json(true); }
    if (name === "embeddings") {
      posts++;
      if (options.providerThrow) throw new Error("private payload and secret must not be logged");
      const data = [{ index: 1, embedding: new Array(3072).fill(0.2) }, { index: 0, embedding: new Array(3072).fill(0.1) }];
      return json(options.provider ?? { model, data, usage: { total_tokens: 4 } }, options.providerStatus ?? 200);
    }
    if (name === "complete_embedding_request") {
      if (options.settlementPending) throw new Error("connection lost");
      const anomaly = body.p_usage_basis === "unknown" || !body.p_result_valid || body.p_actual_tokens > 4;
      state = { ...state, state: anomaly ? "anomaly" : "completed", actual_tokens: body.p_actual_tokens, usage_basis: body.p_usage_basis,
        charged_tokens: anomaly || options.recovery ? 0 : body.p_actual_tokens };
      if (options.creditMode) state.charged_credit_units = Object.hasOwn(options, "creditUnits")
        ? options.creditUnits : anomaly || options.recovery ? "0" : "120";
      if (options.lostSettlementResponse) throw new Error("response lost after commit");
      return json(state);
    }
    if (name === "reject_embedding_dispatch") { state.state = "released"; return json(true); }
    if (name === "mark_embedding_uncertain") { if (state.state === "dispatched") state.state = "reconciliation_pending"; return json(state.state); }
    if (name === "release_embedding_request") { if (state.state === "reserved") state.state = "released"; return json(state.state === "released"); }
    if (name === "claim_editorlm_incident_mail") return json(options.mailClaim ?? { state: 'claimed', notification_id: mailId, events: [incident] });
    if (name === "complete_editorlm_incident_mail") { if (options.mailRecordError) throw new Error('private mail record detail'); return json(body.p_outcome); }
    if (name === "emails") {
      equal(String(url), 'https://api.resend.com/emails'); equal(init?.redirect, 'error'); ok(init?.signal);
      equal(new Headers(init?.headers).get('Idempotency-Key'), `editorlm-incident/${mailId}`);
      if (options.mailThrow) throw new Error('private body and recipient must not be logged');
      return json(options.mailResponse ?? { id: mailId }, options.mailStatus ?? 200);
    }
    throw new Error(`Unexpected test call ${name}`);
  };
  const handler = createEmbeddingHandler({ env: name => env[name], fetch: transport, log: item => logs.push(item), background: options.background });
  return { calls, logs, state: () => state, posts: () => posts,
    run: async (body: unknown = input) => {
      const result = await handler(new Request("https://gateway.example.invalid", { method: "POST", headers: { Authorization: "Bearer user-test" }, body: JSON.stringify(body) }));
      return { status: result.status, data: await result.json() };
    } };
}

Deno.test("credit settlement preserves exact units after a lost response and rejects malformed charges", async () => {
  for (const lostSettlementResponse of [false,true]) {
    const f = fixture({creditMode:true,lostSettlementResponse});
    const result = await f.run();
    equal(result.status,200);
    equal(result.data.usage,{totalTokens:4,basis:"measured",chargedTokens:4,chargedCreditUnits:"120"});
    equal(f.posts(),1);
  }
  for (const creditUnits of [120, null, "01", "-1", "1.1", "1e6", "9223372036854775808"]) {
    const f = fixture({creditMode:true,creditUnits});
    equal((await f.run()).data.error,"settlement_pending");
    equal(f.posts(),1);
  }
  const noCharge = await fixture({creditMode:true,recovery:true}).run();
  equal(noCharge.data.usage.chargedCreditUnits,"0");
});

Deno.test("offline WASM exact counts and canonical normalization", () => {
  equal(countTokens("a"), 1);
  equal(countTokens("Bonjour le monde"), 3);
  const parsed = parseEmbeddingInput({ ...input, chunks: [" \r\nשלום\r\nעולם\n ", "<|endoftext|> 😀"] }, countTokens);
  equal(parsed.chunks, ["שלום\nעולם", "<|endoftext|> 😀"]);
  equal(parsed.inputTokens, parsed.chunks.reduce((sum: number, text: string) => sum + countTokens(text), 0));
});
Deno.test("verified identity, worker authority, exact hold, ordered 3072-dimensional results", async () => {
  const f = fixture(); const result = await f.run();
  equal(result.status, 200); equal(result.data.usage, { totalTokens: 4, basis: "measured", chargedTokens: 4 });
  equal(result.data.embeddings.map((v: number[]) => v[0]), [0.1, 0.2]);
  const reserved = f.calls.find(call => call.name === "reserve_embedding_request")!;
  equal(reserved.body.p_account_id, accountId); equal(reserved.body.p_input_tokens, 4);
  equal(reserved.authorization, "Bearer worker-test"); equal(f.posts(), 1);
  equal(f.calls.find(call => call.name === "get_current_editorlm_account")!.authorization, "Bearer user-test");
  ok(/^[a-f0-9]{64}$/.test(reserved.body.p_input_fingerprint));
});
for (const options of [{ authStatus: 401 }, { authStatus: 503 }, { unverified: true }, { accountStatus: "suspended" }]) {
  Deno.test(`auth gate blocks dispatch ${JSON.stringify(options)}`, async () => { const f = fixture(options); ok((await f.run()).status >= 400); equal(f.posts(), 0); ok(!f.calls.some(c => c.name === "reserve_embedding_request")); });
}
Deno.test("caller cannot supply identity, usage, counts, or invalid Unicode", async () => {
  for (const body of [{ ...input, accountId }, { ...input, inputTokens: 1 }, { ...input, chunks: ["\ud800"] }, { ...input, chunks: ["a".repeat(40_000)] }]) {
    const f = fixture(); equal((await f.run(body)).status, 400); equal(f.posts(), 0);
  }
});
for (const [error, status] of [["rate_limited", 429], ["allowance_exhausted", 402], ["provider_paused", 503], ["entitlement_required", 403]] as const) {
  Deno.test(`reservation refusal ${error}`, async () => { const f = fixture({ reservationError: error }); equal((await f.run()).status, status); equal(f.posts(), 0); });
}
Deno.test("duplicate requests never dispatch again", async () => {
  for (const state of ["reserved", "dispatched", "reconciliation_pending", "completed", "anomaly"]) {
    const f = fixture({ previous: { state, fingerprint_key_id: "v1" } }); equal((await f.run()).status, 409); equal(f.posts(), 0);
  }
});
Deno.test("lost settlement response reconciles committed debit without another call or release", async () => {
  const f = fixture({ lostSettlementResponse: true }); equal((await f.run()).status, 200); equal(f.posts(), 1);
  equal(f.calls.filter(c => c.name === "complete_embedding_request").length, 1); ok(!f.calls.some(c => c.name === "release_embedding_request"));
});
Deno.test("uncertain settlement and provider timeout preserve request and omit secrets", async () => {
  for (const options of [{ settlementPending: true }, { providerThrow: true }, { providerStatus: 503 }]) {
    const f = fixture(options); ok((await f.run()).status >= 500); equal(f.state().state, "reconciliation_pending");
    ok(!f.calls.some(c => c.name === "release_embedding_request")); equal(f.posts(), 1);
    ok(!/private payload|provider-test|worker-test|user-test|Bonjour/.test(JSON.stringify(f.logs)));
  }
});
Deno.test("definite provider rejection releases without fake measured usage", async () => {
  const f = fixture({ providerStatus: 429 }); equal((await f.run()).status, 502); equal(f.state().state, "released");
  ok(!f.calls.some(c => c.name === "complete_embedding_request"));
});
Deno.test("dispatch gate refusal releases only the pre-dispatch hold", async () => {
  const f = fixture({ dispatch: false }); equal((await f.run()).status, 503);
  equal(f.posts(), 0); equal(f.state().state, "released");
  ok(f.calls.some(c => c.name === "release_embedding_request"));
});
Deno.test("missing usage returns vectors with unknown usage and no debit", async () => {
  const provider = { model, data: [0, 1].map(index => ({ index, embedding: new Array(3072).fill(0.1) })) };
  const f = fixture({ provider }); const result = await f.run(); equal(result.status, 200);
  equal(result.data.usage, { totalTokens: null, basis: "unknown", chargedTokens: 0 });
  equal(f.calls.find(c => c.name === "complete_embedding_request")!.body.p_actual_tokens, null);
});
Deno.test("wrong model, duplicate indices and malformed vectors are settled without debit", async () => {
  for (const provider of [{ model: "wrong", data: [] }, { model, data: [{ index: 0, embedding: [1] }, { index: 0, embedding: [1] }] }]) {
    const f = fixture({ provider: { ...provider, usage: { total_tokens: 4 } } }); equal((await f.run()).status, 502);
    equal(f.state().charged_tokens, 0); equal(f.state().state, "anomaly");
    equal(f.calls.find(c => c.name === "complete_embedding_request")!.body.p_result_valid, false);
  }
});
Deno.test("historical HMAC key is selected for retry after rotation; absent key fails closed", async () => {
  const a = fixture(); await a.run();
  const b = fixture({ previous: { fingerprint_key_id: "v1" } }); await b.run();
  const reserved = (f: ReturnType<typeof fixture>) => f.calls.find(c => c.name === "reserve_embedding_request")!.body;
  equal(reserved(a).p_fingerprint_key_id, "v2"); equal(reserved(b).p_fingerprint_key_id, "v1");
  ok(reserved(a).p_input_fingerprint !== reserved(b).p_input_fingerprint);
  const c = fixture({ previous: { fingerprint_key_id: "v0" } }); equal((await c.run()).status, 503); equal(c.posts(), 0);
});

Deno.test('direct incident mail uses only fixed recipients and validated metadata after settlement', async () => {
  const f = fixture({ mail: true }); equal((await f.run()).status, 200);
  const sent = f.calls.find(c => c.name === 'emails')!;
  equal(sent.authorization, 'Bearer re_test_only_key');
  equal(sent.body.to, ['owner@example.invalid']); equal(sent.body.reply_to, 'support@example.invalid');
  ok(!/Bonjour|worker-test|provider-test|user-test|fingerprint|3072/.test(JSON.stringify(sent.body)));
  ok(f.calls.findIndex(c => c.name === 'complete_embedding_request') < f.calls.findIndex(c => c.name === 'emails'));
  equal(f.calls.find(c => c.name === 'complete_editorlm_incident_mail')!.body.p_outcome, 'accepted');
  ok(!/example.invalid|re_test_only_key/.test(JSON.stringify(f.logs)));
});
Deno.test('Resend refusal, timeout, malformed success and receipt failure never change a committed charge', async () => {
  for (const [options, outcome] of [[{ mailStatus: 429 }, 'rejected'], [{ mailStatus: 503 }, 'unknown'],
    [{ mailThrow: true }, 'unknown'], [{ mailResponse: { id: 'private response' } }, 'unknown'], [{ mailRecordError: true }, 'accepted']] as const) {
    const f = fixture({ mail: true, ...options }); const result = await f.run();
    equal(result.status, 200); equal(result.data.usage.chargedTokens, 4); equal(f.posts(), 1);
    equal(f.calls.filter(c => c.name === 'emails').length, 1);
    equal(f.calls.find(c => c.name === 'complete_editorlm_incident_mail')!.body.p_outcome, outcome);
    ok(!f.calls.some(c => c.name === 'release_embedding_request' || c.name === 'mark_embedding_uncertain'));
    ok(!/private|example.invalid|re_test_only_key|Bonjour/.test(JSON.stringify(f.logs)));
  }
});
Deno.test('no incidents, exhausted email allowance, invalid sender or unverified user sends nothing', async () => {
  for (const options of [{ mailClaim: { state: 'none' } }, { mailClaim: { state: 'quota_suppressed' } },
    { env: { EDITORLM_ALERT_FROM: 'bad\r\nBcc: stranger@example.invalid' } }, { unverified: true }]) {
    const f = fixture({ mail: true, ...options }); await f.run(); ok(!f.calls.some(c => c.name === 'emails'));
  }
});
Deno.test('untrusted incident strings and arbitrary metrics cannot enter outgoing email', async () => {
  for (const event of [{ ...incident, code: 'user prompt' }, { ...incident, account_id: 'an email address' },
    { ...incident, created_at: 'https://secret.example.invalid' }, { ...incident, metrics: { document: 'secret source' } },
    { ...incident, metrics: { reserved_tokens: 'raw text' } }, { ...incident, metrics: { reserved_tokens: -1 } }]) {
    const f = fixture({ mail: true, mailClaim: { state: 'claimed', notification_id: mailId, events: [event] } });
    equal((await f.run()).status, 200); ok(!f.calls.some(c => c.name === 'emails'));
    equal(f.calls.find(c => c.name === 'complete_editorlm_incident_mail')!.body.p_outcome, 'unknown');
    ok(!/user prompt|secret source|raw text/.test(JSON.stringify(f.logs)));
  }
  ok(renderIncidentMessage([{ ...incident, code: 'recovery_ratio_estimated', account_id: null,
    metrics: { utc_day: '2026-09-05', measured_recovery_tokens: 100, estimated_recovery_tokens: 100 } }]).includes('estimated_recovery_tokens: 100'));
});
Deno.test('host-retained background mail does not delay the response and is observed to finish', async () => {
  const retained: Promise<void>[] = [];
  const f = fixture({ mail: true, background: (task: Promise<void>) => retained.push(task) });
  equal((await f.run()).status, 200); equal(retained.length, 1);
  await Promise.all(retained);
  equal(f.calls.find(c => c.name === 'complete_editorlm_incident_mail')!.body.p_outcome, 'accepted');
  const fallback = fixture({ mail: true, background: () => { throw new Error('host registration failed'); } });
  equal((await fallback.run()).status, 200);
});
Deno.test('bounded Resend response and a failed claim never expose raw exceptions or send twice', async () => {
  const logs: Row[] = [], completed: Row[] = [];
  const notify = createIncidentNotifier({ env: name => (mailConfig as Row)[name], log: row => logs.push(row),
    fetch: () => Promise.resolve(new Response('x'.repeat(20_000))) });
  const rpc = async (name: string, args: Row) => {
    if (name === 'claim_editorlm_incident_mail') return { state: 'claimed', notification_id: mailId, events: [incident] };
    completed.push(args); return 'unknown';
  };
  await notify({ p_account_id: accountId, p_request_id: requestId }, rpc);
  equal(completed.length, 1); equal(completed[0].p_outcome, 'unknown');
  await notify({}, () => { throw new Error('private database details'); });
  ok(!JSON.stringify(logs).includes('private database details'));
});


Deno.test("failure responses retain only the safe stage and provider HTTP status", async () => {
  for (const status of [401, 429, 503]) {
    const f = fixture({ providerStatus: status, provider: { error: { message: "private source and provider secret" } } });
    const result = await f.run();
    equal(result.status, 502);
    equal(result.data, { error: "embedding_unavailable", diagnostic: { stage: "provider_request", providerStatus: status } });
    ok(!JSON.stringify(result.data).includes("private"));
    ok(!JSON.stringify(f.logs).includes("private"));
  }
  const beforeDispatch = await fixture({ reservationError: "rate_limited" }).run();
  equal(beforeDispatch.data, { error: "rate_limit_exceeded", diagnostic: { stage: "reservation" } });
  const uncertain = fixture({ providerThrow: true });
  const lost = await uncertain.run();
  equal(lost.data, { error: "embedding_unavailable", diagnostic: { stage: "provider_request" } });
  equal(uncertain.state().state, "reconciliation_pending");
});
