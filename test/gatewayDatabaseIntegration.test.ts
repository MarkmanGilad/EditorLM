import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const supabaseUrl = process.env.EDITORLM_TEST_SUPABASE_URL;
const publishableKey = process.env.EDITORLM_TEST_SUPABASE_PUBLISHABLE_KEY;
const accessToken = process.env.EDITORLM_TEST_ACCESS_TOKEN;
const configured = Boolean(supabaseUrl && publishableKey && accessToken);

test("deployed accounting refuses end-user reservation RPCs", {
  skip: configured ? false : "Optional deployed check: configure EDITORLM_TEST_SUPABASE_URL, EDITORLM_TEST_SUPABASE_PUBLISHABLE_KEY and EDITORLM_TEST_ACCESS_TOKEN. Local PostgreSQL coverage runs separately.",
}, async () => {
  // Synthetic nonexistent identity: even an accidentally overbroad ACL cannot
  // create a hold on a real account. A stale/missing RPC is a failure, not a pass.
  const result = await fetch(`${supabaseUrl}/rest/v1/rpc/reserve_embedding_request`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { apikey: publishableKey!, Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_account_id: randomUUID(), p_request_id: randomUUID(), p_input_tokens: 1,
      p_chunk_count: 1, p_input_fingerprint: "a".repeat(64), p_recovery_of_request_id: null, p_fingerprint_key_id: "v1" }),
  });
  const payload = await result.json() as { code?: string };
  assert.equal(result.status, 403);
  assert.equal(payload.code, "42501");
});
