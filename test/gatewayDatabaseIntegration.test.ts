import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

type ReservationRow = { state?: string; should_execute?: boolean };

const supabaseUrl = process.env.EDITORLM_TEST_SUPABASE_URL;
const publishableKey = process.env.EDITORLM_TEST_SUPABASE_PUBLISHABLE_KEY;
const accessToken = process.env.EDITORLM_TEST_ACCESS_TOKEN;
const configured = Boolean(supabaseUrl && publishableKey && accessToken);

test("Stage 7 database serializes concurrent reservations and reactivates a released retry", {
  skip: configured ? false : "Set the three EDITORLM_TEST_SUPABASE_* variables for an explicit database integration run.",
}, async () => {
  const releasedRequestId = randomUUID();
  const concurrentRequestId = randomUUID();

  try {
    const first = await reserve(releasedRequestId, 100, 1);
    assert.equal(first.should_execute, true);
    await rpc("release_embedding_request", { p_request_id: releasedRequestId });
    const retry = await reserve(releasedRequestId, 120, 2);
    assert.equal(retry.state, "reserved");
    assert.equal(retry.should_execute, true);

    const concurrent = await Promise.all([
      reserve(concurrentRequestId, 100, 1),
      reserve(concurrentRequestId, 100, 1),
    ]);
    assert.equal(concurrent.filter((row) => row.should_execute).length, 1);
    assert.equal(concurrent.filter((row) => !row.should_execute && row.state === "reserved").length, 1);
  } finally {
    await Promise.allSettled([
      rpc("release_embedding_request", { p_request_id: releasedRequestId }),
      rpc("release_embedding_request", { p_request_id: concurrentRequestId }),
    ]);
  }
});

async function reserve(requestId: string, estimatedTokens: number, chunkCount: number): Promise<ReservationRow> {
  const value = await rpc("reserve_embedding_request", {
    p_request_id: requestId,
    p_estimated_tokens: estimatedTokens,
    p_chunk_count: chunkCount,
  });
  const row = Array.isArray(value) ? value[0] : value;
  assert.ok(row && typeof row === "object");
  return row as ReservationRow;
}

async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: publishableKey!,
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Stage 7 database integration RPC ${name} failed (${response.status}).`);
  }
  return payload;
}
