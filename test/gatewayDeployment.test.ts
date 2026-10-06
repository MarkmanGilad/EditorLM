import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the fresh baseline replaces historical direct balance assignments", async () => {
  const baseline = await readFile("gateway/supabase/baseline/001_accounts.sql", "utf8");
  assert.match(baseline, /signup_grant_tokens bigint not null default 2000000/);
  assert.match(baseline, /editorlm_private.post_credit/);
  assert.match(baseline, /email_confirmed_at/);
  assert.match(baseline, /credit_ledger/);
  assert.doesNotMatch(baseline, /set allowance_tokens = 1000000/);
});

test("Edge uses the canonical parser and privileged fenced accounting", async () => {
  const edge = await readFile("gateway/supabase/functions/embedding-gateway/handler.ts", "utf8");
  assert.match(edge, /parseEmbeddingInput/);
  assert.match(edge, /begin_embedding_dispatch/);
  assert.match(edge, /p_attempt_id/);
  assert.match(edge, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(edge, /get_embedding_request_state/);
  assert.match(edge, /mark_embedding_uncertain/);
  assert.doesNotMatch(edge, /reservationPaddingTokens|reserve_embedding_recovery|p_estimated_tokens/);
});

test("real database and Deno failure-path suites are explicit release checks", async () => {
  const database = await readFile("scripts/test-accounts-db.cjs", "utf8");
  const edge = await readFile("gateway/supabase/functions/embedding-gateway/handler_test.ts", "utf8");
  assert.match(database, /Promise.all/);
  assert.match(database, /reconcile_editorlm_credit/);
  assert.match(database, /permission denied/);
  assert.match(edge, /lost settlement response/);
  assert.match(edge, /missing usage/);
  assert.match(edge, /without debit/);
});

test("embedding token lookup does not repeat the account-status round trip", async () => {
  const accountService = await readFile("src/gateway/accountService.ts", "utf8");
  const start = accountService.indexOf("async getActiveAccessToken");
  const end = accountService.indexOf("async completePasswordlessSignIn", start);
  const method = accountService.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(method, /this\.state\(\)/);
  assert.match(method, /refreshSession/);
});

test("account hosting is a separate paid native service with operator-supplied secrets and gated deployment", async () => {
  const blueprint = await readFile("render-accounts.yaml", "utf8");
  assert.match(blueprint, /name: editorlm-account-service\s+runtime: python\s+plan: 0\.5c-512mb/);
  assert.match(blueprint, /rootDir: gateway\/account-service/);
  assert.match(blueprint, /buildCommand: python -m pip install -r requirements.txt/);
  assert.match(blueprint, /startCommand: python serve.py/);
  assert.match(blueprint, /healthCheckPath: \/healthz/);
  assert.match(blueprint, /autoDeployTrigger: checksPass/);
  assert.match(blueprint, /- app.editorlm.com/);
  assert.doesNotMatch(blueprint, /service_role|SERVICE_ROLE|dockerfilePath|preDeployCommand|initialDeployHook|generateValue/);
  const required = [...(await readFile("gateway/account-service/main.py", "utf8")).matchAll(/os\.environ\["([A-Z_]+)"\]/g)]
    .map(match => match[1]);
  const declared = [...blueprint.matchAll(/- key: ([A-Z_]+)\s+sync: false/g)].map(match => match[1]);
  assert.deepEqual([...new Set(declared)].sort(), [...new Set(required)].sort());
  assert.equal(blueprint.match(/- key:/g)?.length, declared.length, "No embedded credential values");
  assert.equal((await readFile("gateway/account-service/.python-version", "utf8")).trim(), "3.12");
  assert.doesNotMatch(await readFile("render.yaml", "utf8"), /editorlm-account-service/, "Do not mutate the existing service to create accounts");
});
