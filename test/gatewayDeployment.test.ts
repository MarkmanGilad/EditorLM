import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Stage 7 hardening migration makes retries, settlement, and rate limiting explicit", async () => {
  const migration = await readFile("gateway/supabase/migrations/202608210001_editorlm_gateway_hardening.sql", "utf8");

  assert.match(migration, /should_execute boolean/);
  assert.match(migration, /existing\.state = 'released'/);
  assert.match(migration, /existing\.state = 'reserved'/);
  assert.match(migration, /used_tokens \+ reserved_tokens <= allowance_tokens/);
  assert.match(migration, /p_actual_tokens > request_row\.reserved_tokens/);
  assert.match(migration, /consume_embedding_rate_limit/);
  assert.match(migration, /request_count >= 30/);
});

test("Stage 7 Edge Function blocks duplicate execution and uses a multilingual-safe reservation", async () => {
  const edgeFunction = await readFile("gateway/supabase/functions/embedding-gateway/index.ts", "utf8");

  assert.match(edgeFunction, /consume_embedding_rate_limit/);
  assert.match(edgeFunction, /Array\.isArray\(reservation\)/);
  assert.match(edgeFunction, /request_in_progress/);
  assert.match(edgeFunction, /new TextEncoder\(\)/);
  assert.match(edgeFunction, /reservationPaddingTokensPerChunk = 8/);
  assert.doesNotMatch(edgeFunction, /characterCount \/ 4/);
});

test("Stage 7 ships a real-database lifecycle test for the hardening migration", async () => {
  const databaseTest = await readFile("gateway/supabase/tests/embedding_gateway_hardening.sql", "utf8");

  assert.match(databaseTest, /create extension if not exists pgtap/);
  assert.match(databaseTest, /reserve_embedding_request/);
  assert.match(databaseTest, /release_embedding_request/);
  assert.match(databaseTest, /complete_embedding_request/);
  assert.match(databaseTest, /second in-flight reservation cannot execute/);
  assert.match(databaseTest, /actual usage above reservation is rejected/);
});

test("Stage 7 embedding token lookup does not repeat the account-status round trip", async () => {
  const accountService = await readFile("src/gateway/accountService.ts", "utf8");
  const start = accountService.indexOf("async getActiveAccessToken");
  const end = accountService.indexOf("async completePasswordlessSignIn", start);
  const method = accountService.slice(start, end);

  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(method, /this\.state\(\)/);
  assert.match(method, /refreshSession/);
});

test("Stage 8 gateway recovery is bounded and does not deduct the user's allowance twice", async () => {
  const migration = await readFile("gateway/supabase/migrations/202608220001_editorlm_embedding_recovery.sql", "utf8");
  const edgeFunction = await readFile("gateway/supabase/functions/embedding-gateway/index.ts", "utf8");
  assert.match(migration, /embedding_requests_one_recovery/);
  assert.match(migration, /charged_to_account boolean not null default true/);
  assert.match(migration, /values \(current_account_id, p_recovery_request_id, p_chunk_count, p_estimated_tokens, false/);
  assert.match(migration, /if request_row\.charged_to_account then/);
  assert.match(edgeFunction, /reserve_embedding_recovery/);
  assert.match(edgeFunction, /X-Client-Request-Id/);
});

test("Gateway failure logs identify the failing service stage without logging source text or credentials", async () => {
  const edgeFunction = await readFile("gateway/supabase/functions/embedding-gateway/index.ts", "utf8");

  assert.match(edgeFunction, /event: "embedding_gateway_failure"/);
  assert.match(edgeFunction, /providerStatus: failure\.providerStatus/);
  assert.match(edgeFunction, /providerCode: failure\.providerCode/);
  assert.match(edgeFunction, /settlementCode: failure\.settlementCode/);
  assert.doesNotMatch(edgeFunction, /console\.error\([^\n]*payload\.chunks/);
  assert.doesNotMatch(edgeFunction, /console\.error\([^\n]*openAiKey/);
});

test("Beta users receive a one-million-token allowance", async () => {
  const migration = await readFile("gateway/supabase/migrations/202608220003_editorlm_beta_allowance.sql", "utf8");

  assert.match(migration, /allowance_tokens set default 1000000/);
  assert.match(migration, /update public\.editorlm_invites[\s\S]*allowance_tokens = 1000000/);
  assert.match(migration, /update public\.embedding_entitlements[\s\S]*allowance_tokens = 1000000/);
});

test("The free grant is raised to two million tokens without lowering any existing allowance", async () => {
  const migration = await readFile("gateway/supabase/migrations/202609030002_editorlm_free_grant_allowance.sql", "utf8");

  assert.match(migration, /allowance_tokens set default 2000000/);
  assert.match(migration, /update public\.editorlm_invites[\s\S]*allowance_tokens = 2000000[\s\S]*where allowance_tokens < 2000000/);
  assert.match(migration, /update public\.embedding_entitlements[\s\S]*allowance_tokens = 2000000[\s\S]*where allowance_tokens < 2000000/);
});

test("managed skill delivery has separate entitlement and bounded rate authorization", async () => {
  const migration = await readFile("gateway/supabase/migrations/202609030001_editorlm_skill_entitlement.sql", "utf8");
  assert.match(migration, /create table if not exists public\.skill_entitlements/);
  assert.match(migration, /create or replace function public\.authorize_skill_request/);
  assert.match(migration, /a\.status = 'active'/);
  assert.match(migration, /current_count > 60/);
  assert.match(migration, /return 'entitlement_required'/);
  assert.match(migration, /return 'rate_limited'/);
  assert.match(migration, /grant execute on function public\.authorize_skill_request\(\) to authenticated/);
});
