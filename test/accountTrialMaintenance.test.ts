import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
const { maintain, run } = createRequire(resolve("package.json"))("./scripts/billing-trial-maintenance.cjs");
const clean = { enabled: true, pending_expiry_accounts: 0, pending_identity_rows: 0, unresolved_expiry_alerts: 0, unresolved_identity_alerts: 0 };
const key = "e30." + Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url") + ".test";

test("trial maintenance is disabled without activation and never reads credentials or sends a request", async () => {
  const output: string[] = [];
  assert.equal(await run({}, { fetcher: () => { throw Error("Unexpected network"); }, output: (v: string) => output.push(v) }), 0);
  assert.deepEqual(output.map(v => JSON.parse(v)), [{ status: "disabled" }]);
});
test("inactive website cutover permits only the health read", async () => {
  const calls: string[] = [];
  const result = await maintain(async (name: string) => { calls.push(name); return { ...clean, enabled: false, pending_identity_rows: 7 }; });
  assert.equal(result.status, "cutover_inactive");
  assert.deepEqual(calls, ["get_editorlm_trial_maintenance_health"]);
});
test("trial maintenance commits bounded cleanup then checks health without logging returned private fields", async () => {
  const calls: [string, object][] = [];
  let reads = 0;
  const result = await maintain(async (name: string, args: object) => {
    calls.push([name, args]);
    if (name === "get_editorlm_trial_maintenance_health") return { ...clean, pending_expiry_accounts: reads++ ? 0 : 1, pending_identity_rows: reads === 1 ? 1 : 0, email: "private@example.invalid" };
    return name === "expire_editorlm_free_allocations" ? { cancelled_tokens: 30, failed_accounts: 0 } : 1;
  });
  assert.deepEqual(result, { status: "healthy", ...clean, cancelled_tokens: 30, removed_identity_rows: 1, failed_accounts: 0, batches: 1 });
  assert.deepEqual(calls.slice(1, 3), [["expire_editorlm_free_allocations", { p_limit: 100 }], ["cleanup_editorlm_trial_identities", { p_limit: 1000 }]]);
});
test("cleanup failures stop repeated attempts and unresolved identity alerts fail even without a backlog", async () => {
  let writes = 0;
  const result = await maintain(async (name: string) => {
    if (name === "get_editorlm_trial_maintenance_health") return { ...clean, pending_expiry_accounts: 1 };
    writes++; return { cancelled_tokens: 0, failed_accounts: 1 };
  });
  assert.equal(result.status, "attention_required");
  assert.equal(writes, 1);
  const alert = await maintain(async () => ({ ...clean, unresolved_identity_alerts: 1 }));
  assert.equal(alert.status, "attention_required");
  assert.equal(alert.batches, 0);
});
test("a sustained cleanup backlog is bounded and never reported healthy", async () => {
  let writes = 0;
  const result = await maintain(async (name: string) => {
    if (name === "get_editorlm_trial_maintenance_health") return { ...clean, pending_identity_rows: 9999 };
    writes++; return 1000;
  });
  assert.equal(writes, 5);
  assert.equal(result.removed_identity_rows, 5000);
  assert.equal(result.status, "attention_required");
});
test("an uncertain RPC is not retried or printed and redirects are forbidden", async () => {
  const output: string[] = []; let calls = 0;
  const result = await run({ EDITORLM_TRIAL_MAINTENANCE_ENABLED: "true", EDITORLM_TRIAL_MAINTENANCE_KEY: key }, {
    output: (v: string) => output.push(v), fetcher: async (url: string, options: RequestInit) => {
      calls++;
      assert.equal(new URL(url).origin, "https://kggaqypblwbpttlovtns.supabase.co");
      assert.equal(options.redirect, "error");
      assert.equal((options.headers as Record<string, string>).authorization, "Bearer " + key);
      throw Error("private server response " + key);
    },
  });
  assert.equal(result, 1); assert.equal(calls, 1);
  assert.deepEqual(output.map(v => JSON.parse(v)), [{ status: "failed", code: "maintenance_rpc_unavailable" }]);
});
test("worker rejects malformed metadata and fails the scheduler on persistent alerts", async () => {
  for (const value of [null, { ...clean, pending_identity_rows: -1 }, { ...clean, enabled: "true" }, { ...clean, pending_expiry_accounts: Number.MAX_SAFE_INTEGER + 1 }]) {
    await assert.rejects(maintain(async () => value), /maintenance_response_invalid/);
  }
  const output: string[] = [];
  assert.equal(await run({ EDITORLM_TRIAL_MAINTENANCE_ENABLED: "true", EDITORLM_TRIAL_MAINTENANCE_KEY: key }, {
    output: (v: string) => output.push(v), fetcher: async () => new Response(JSON.stringify({ ...clean, unresolved_identity_alerts: 1 })),
  }), 2);
  assert.equal(JSON.parse(output[0]).status, "attention_required");
});
test("missing or user-role credentials stop before transport", async () => {
  for (const candidate of [undefined, "secret", "e30." + Buffer.from('{"role":"authenticated"}').toString("base64url") + ".test"]) {
    const output: string[] = [];
    assert.equal(await run({ EDITORLM_TRIAL_MAINTENANCE_ENABLED: "true", EDITORLM_TRIAL_MAINTENANCE_KEY: candidate }, {
      fetcher: () => { throw Error("Unexpected network"); }, output: (v: string) => output.push(v),
    }), 1);
    assert.deepEqual(JSON.parse(output[0]), { status: "failed", code: "maintenance_configuration_invalid" });
  }
});
