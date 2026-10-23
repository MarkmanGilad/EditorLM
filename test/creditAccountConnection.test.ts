import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { parseServiceDeployment } from "../src/gateway/serviceDeployment.js";
import { readAccountSession } from "../src/gateway/accountSessionRead.js";

const deployment = parseServiceDeployment({ schemaVersion: 1, target: "dedicated-test",
  accountDeployment: { name: "credits-new-azure", projectRef: "abcdefghijklmnopqrst",
    origin: "https://billing-test.editorlm.com", ledgerUnit: "microcredits" },
  publishableKey: "sb_publishable_fixture", skillsOrigin: "https://billing-skills-test.editorlm.com" });
const userId = "11111111-1111-4111-8111-111111111111";
const binding = { userId, key: "a".repeat(43), deploymentId: deployment.id };
const session = { userId, accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresIn: 3600, refreshKind: "account-oauth" };
const targetModule = {
  serviceDeployment: () => deployment, accountWebOrigin: () => deployment.origins["account-web"],
  protectedAccountConfiguration: () => ({ url: deployment.origins.account, publishableKey: deployment.publishableKey, ledgerUnit: "microcredits" }),
};
function moduleFixture(name: string, overrides: Record<string, unknown> = {}, globals: object = {}): Record<string, any> {
  const filename = join(__dirname, `../src/gateway/${name}.js`), exports: Record<string, any> = {}, realRequire = createRequire(filename);
  runInNewContext(readFileSync(filename, "utf8"), { exports, Error, URL, Date, Buffer, AbortSignal, setTimeout,
    require: (name: string) => name === "./serviceDeployment.js" ? targetModule : overrides[name] ?? realRequire(name), ...globals });
  return exports;
}

test("cloud binding never sends legacy or foreign credentials to the new account service", async () => {
  const cloud = moduleFixture("cloudAccountConnection");
  let calls = 0;
  const send = async (url: string, init: RequestInit) => {
    calls++; assert.equal(url, deployment.origins["account-web"] + "/api/cloud/account/redeem");
    assert.equal(init.redirect, "error");
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${binding.key}`);
    return Response.json(session);
  };
  for (const deploymentId of [undefined, "legacy", deployment.id + ":other"])
    await assert.rejects(cloud.redeemCloudAccount({ ...binding, deploymentId }, send), /binding_invalid/);
  assert.equal(calls, 0);
  assert.equal((await cloud.redeemCloudAccount(binding, send)).userId, userId);
  assert.equal(calls, 1);
});

function accountFixture(warningReply?: (init: RequestInit) => Promise<Response>, billingReply?: (init: RequestInit) => Promise<Response>, stopReply?: (init: RequestInit) => Promise<Response>) {
  const secrets = new Map<string, string>();
  let secretReader: ((key: string) => Promise<string | undefined>) | undefined;
  const calls: { url: string; init: RequestInit }[] = [];
  const reply = () => ({ balance_unit: "microcredits", units_per_credit: "1000000",
    account: { status: "active", allowance_credit_units: "400000000", used_credit_units: "1", reserved_credit_units: "0",
      model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000 },
    plan_active: true, next_change_at: null, plan: { service_allowed: true, legacy_fallback: false,
      administrator_access: true, assignment: null, as_of: new Date().toISOString() } });
  const transport = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url === deployment.origins.account + "/rest/v1/rpc/get_current_editorlm_credit_billing") return Response.json(reply());
    if (url === deployment.origins.account + "/rest/v1/rpc/get_current_editorlm_credit_usage_warnings" && warningReply) return warningReply(init);
    if (url === "https://test-cloud.editorlm.com/api/editorlm/workspace/billing-status" && billingReply) return billingReply(init);
    if (url === "https://test-cloud.editorlm.com/api/editorlm/workspace/owner-stop" && stopReply) return stopReply(init);
    throw Error("unexpected synthetic request: " + url);
  };
  const exports = moduleFixture("accountService", {
    vscode: { workspace: { getConfiguration: () => ({ get: () => "https://attacker.example" }) } },
    "./accountSessionRead.js": { readAccountSession: (read: () => PromiseLike<string | undefined>) => readAccountSession(read, 15) },
    "node:fs/promises": { mkdir: async () => {} },
    "../core/usageConsent.js": { editorLmApplicationDataRoot: () => "fixture" },
    "../shared/ownedFileLock.js": { acquireOwnedFileLock: async () => ({ release: async () => {} }) },
    "./cloudAccountConnection.js": { readCloudAccountBinding: async () => binding, redeemCloudAccount: async () => session },
    "./accountRefreshTransport.js": { accountRefreshResponse: async (url: string, headers: object, body: string) => {
      calls.push({ url, init: { headers, body } as RequestInit });
      assert.equal(url, deployment.origins["account-web"] + "/api/desktop/refresh");
      assert.equal(JSON.parse(body).user_id, userId);
      return { response: { ok: true, status: 200 }, values: { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600 } };
    } },
  }, { fetch: transport });
  const account = new exports.EditorLmAccountService({ get: async (key: string) => secretReader ? secretReader(key) : secrets.get(key),
    store: async (key: string, value: string) => secrets.set(key, value), delete: async (key: string) => secrets.delete(key),
    onDidChange: () => ({ dispose() {} }) });
  return { account, secrets, calls, setSecretReader: (reader: typeof secretReader) => { secretReader = reader; } };
}

test("unresponsive editor session cannot trigger a late account request and a foreground retry recovers", async () => {
  const f = accountFixture();
  try {
    await f.account.connectCloudAccount();
    const before = f.calls.length;
    const saved = f.secrets.get("editorlm.accountSession")!;
    let resume!: (value: string) => void;
    f.setSecretReader(() => new Promise(resolve => { resume = resolve; }));
    await assert.rejects(f.account.getAllowanceSnapshot(), /editorlm_account_session_timeout/);
    assert.equal(f.calls.length, before);
    resume(saved);
    await new Promise<void>(done => setImmediate(done));
    assert.equal(f.calls.length, before);
    assert.equal(f.secrets.get("editorlm.accountSession"), saved);
    f.setSecretReader(undefined);
    assert.equal((await f.account.getAllowanceSnapshot()).accountStatus, "active");
    assert.equal(f.calls.length, before + 1);
  } finally { f.account.dispose(); }
});

const warningEvidence = () => ({ observed_at: "2026-10-11T12:00:00Z", monthly_periods: [], machine_balance: { status: "not_applicable" },
  policy: { revision: 2, effective_at: "2026-10-10T12:00:00Z",
    definition: { monthly_percent: 80, remaining_minutes: 120, inactive_minutes: 60 } } });

const billingStatusEvidence = () => ({ schemaVersion: 1, userId, observedAtUs: "1000000", power: "running", operation: "none",
  funding: "funded", fundingReason: null, hourlyCreditUnits: "40000000", rateRevision: 2,
  rateAppliesUntilUs: "3601000000", chargeMode: "reserved", stopBlocker: "unknown", workloadObservedAtUs: null });

test("cloud billing status sends only owner bearer to fixed isolated controller and refreshes once", async () => {
  let calls = 0;
  const f = accountFixture(undefined, async init => {
    calls++; assert.equal(init.redirect, "error"); assert.equal(init.method, "POST"); assert.equal(init.body, "{}");
    const headers = init.headers as Record<string,string>;
    assert.equal(headers.Authorization, calls === 1 ? "Bearer fixture-access" : "Bearer rotated-access");
    assert.equal(headers.apikey, undefined); assert.equal(headers["Cache-Control"], "no-store");
    return calls === 1 ? new Response(null, { status: 401 }) : Response.json(billingStatusEvidence());
  });
  try {
    await f.account.connectCloudAccount();
    const result = await f.account.getCloudBillingStatus();
    assert.equal(calls, 2); assert.equal(result.scope, JSON.stringify([deployment.id, userId]));
    assert.equal(result.value.hourlyCreditUnits, "40000000");
  } finally { f.account.dispose(); }
});

test("cloud billing status rejects foreign owner and sign-out during a successful response", async () => {
  for (const signOut of [false, true]) {
    const f = accountFixture(undefined, async () => {
      if (signOut) f.secrets.delete("editorlm.accountSession");
      return Response.json({ ...billingStatusEvidence(), userId: signOut ? userId : "22222222-2222-4222-8222-222222222222" });
    });
    try {
      await f.account.connectCloudAccount();
      await assert.rejects(f.account.getCloudBillingStatus(), /editorlm_(account_changed|cloud_billing_status_invalid)/);
    } finally { f.account.dispose(); }
  }
});

test("manual shutdown uses only the displayed owner and fixed controller; unknown outcomes are not retried", async () => {
  let calls = 0;
  const f = accountFixture(undefined, undefined, async init => {
    calls++; assert.equal(init.method, "POST"); assert.equal(init.body, "{}"); assert.equal(init.redirect, "error");
    assert.equal((init.headers as any).Authorization, "Bearer fixture-access");
    return Response.json({ schemaVersion: 1, userId, action: "accepted" });
  });
  try {
    await f.account.connectCloudAccount();
    await assert.rejects(f.account.requestCloudStop("foreign-displayed-scope"), /editorlm_account_changed/);
    assert.equal(calls, 0);
    assert.equal((await f.account.requestCloudStop(JSON.stringify([deployment.id, userId]))).value, "accepted");
    assert.equal(calls, 1);
  } finally { f.account.dispose(); }
  for (const reply of [() => new Response(null, { status: 503 }),
    () => Response.json({ schemaVersion: 1, userId, action: "stopped" }),
    () => Response.json({ schemaVersion: 1, userId: "22222222-2222-4222-8222-222222222222", action: "accepted" })]) {
    let count = 0;
    const g = accountFixture(undefined, undefined, async () => { count++; return reply(); });
    try {
      await g.account.connectCloudAccount();
      await assert.rejects(g.account.requestCloudStop(JSON.stringify([deployment.id, userId])));
      assert.equal(count, 1);
    } finally { g.account.dispose(); }
  }
});

test("credit warnings use only the protected owner deployment and refresh one unauthorized read", async () => {
  let count = 0;
  const f = accountFixture(async init => {
    count++;
    assert.equal(init.redirect, "error");
    assert.equal(init.body, "{}");
    assert.equal((init.headers as Record<string,string>).Authorization, count === 1 ? "Bearer fixture-access" : "Bearer rotated-access");
    return count === 1 ? new Response(null, { status: 401 }) : Response.json(warningEvidence());
  });
  try {
    await f.account.connectCloudAccount();
    const result = await f.account.getCreditUsageWarnings();
    assert.equal(result.scope, JSON.stringify([deployment.id,userId]));
    assert.equal(result.value.monthlyPercent, 80); assert.equal(count, 2);
    assert.equal(await f.account.isCurrentCreditWarningScope(result.scope), true);
    assert.equal(await f.account.isCurrentCreditWarningScope(JSON.stringify(["legacy",userId])), false);
    f.secrets.delete("editorlm.accountSession");
    assert.equal(await f.account.isCurrentCreditWarningScope(result.scope), false);
  } finally { f.account.dispose(); }
});

test("credit warnings discard a response when sign-out happens during the request", async () => {
  const f = accountFixture(async () => {
    f.secrets.delete("editorlm.accountSession");
    return Response.json(warningEvidence());
  });
  try {
    await f.account.connectCloudAccount();
    await assert.rejects(f.account.getCreditUsageWarnings(), /editorlm_account_changed/);
  } finally { f.account.dispose(); }
});

test("new account login, exact credit RPC and refresh remain bound to the operator deployment", async () => {
  const f = accountFixture();
  try {
    await f.account.connectCloudAccount();
    assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).deploymentId, deployment.id);
    assert.equal(await f.account.getActiveAccessToken(), session.accessToken);
    const snapshot = await f.account.getAllowanceSnapshot();
    assert.equal(snapshot.balanceUnit, "microcredits"); assert.equal(snapshot.allowanceCreditUnits, "400000000");
    assert.equal((f.calls[0]!.init.headers as Record<string, string>).apikey, deployment.publishableKey);
    assert.equal((f.calls[0]!.init.headers as Record<string, string>).Authorization, "Bearer fixture-access");
    assert.equal(await f.account.getActiveAccessToken(true), "rotated-access");
    assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).deploymentId, deployment.id);
    await f.account.getAllowanceSnapshot();
    assert.equal((f.calls[2]!.init.headers as Record<string, string>).Authorization, "Bearer rotated-access");
  } finally { f.account.dispose(); }
});

test("saved foreign sessions cannot authorize a request or a refresh in the credit deployment", async () => {
  const f = accountFixture();
  try {
    for (const deploymentId of [undefined, "legacy", deployment.id + ":other"]) {
      f.secrets.set("editorlm.accountSession", JSON.stringify({ ...session, expiresAt: Date.now() + 60000, deploymentId }));
      assert.equal(await f.account.readSession(), undefined);
      await assert.rejects(f.account.getActiveAccessToken());
    }
    assert.equal(f.calls.length, 0);
  } finally { f.account.dispose(); }
});

test("new embedding transport overrides project endpoints and requires explicit credit charges", async () => {
  const transport = moduleFixture("transportPolicy");
  let includeCredits = true, calls = 0;
  const gateway = moduleFixture("embeddingGatewayClient", { "./transportPolicy.js": transport }, {
    fetch: async (url: string, init: RequestInit) => {
      calls++; assert.equal(url, deployment.origins.account + "/functions/v1/embedding-gateway");
      assert.equal(init.redirect, "error");
      assert.equal((init.headers as Record<string, string>).apikey, deployment.publishableKey);
      assert.equal((init.headers as Record<string, string>).Authorization, "Bearer isolated-token");
      return Response.json({ model: "text-embedding-3-large", embeddings: [new Array(3072).fill(0.1)],
        usage: { totalTokens: 1, chargedTokens: 1, basis: "measured", ...(includeCredits ? { chargedCreditUnits: "1" } : {}) } });
    },
  });
  const client = new gateway.EditorLmEmbeddingGatewayClient({ gatewayUrl: "https://attacker.example", publishableKey: "wrong",
    sessionProvider: { getActiveAccessToken: async () => "isolated-token" } });
  const request = { requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff", model: "text-embedding-3-large", chunks: ["Synthetic test"] };
  assert.equal((await client.embed(request)).usage.chargedCreditUnits, "1");
  includeCredits = false;
  await assert.rejects(client.embed(request), /required credit units/);
  assert.equal(calls, 2);
});
