import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { SkillGatewayClient, type SkillReferenceGatewayResult } from "../src/gateway/skillGatewayClient.js";

const request = { name: "editorlm-draft", version: "9.0.0", clientVersion: "99.0.0",
  requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff", referenceIds: ["shared.hebrew", "shared.source-references"], capabilities: [] };
const body = "# Full reference\r\n\nעברית and quotes \"text\".\n";
function response(): SkillReferenceGatewayResult {
  return { name: request.name, version: request.version, minimumClientVersion: "2.4.4",
    references: [{ id: request.referenceIds[0], body, sha256: createHash("sha256").update(body).digest("hex") }],
    remaining_reference_ids: request.referenceIds.slice(1), requestId: request.requestId,
    expiresAt: new Date(Date.now() + 60_000).toISOString() };
}

test("reference gateway transports the bound version privately and preserves exact whole bodies", async () => {
  const refreshes: (boolean | undefined)[] = [];
  let calls = 0;
  const client = new SkillGatewayClient({ serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async force => { refreshes.push(force); return "token"; } },
    fetchImplementation: async (url, init) => {
      assert.equal(String(url), "https://skills.editorlm.example/v1/skills/references/get");
      assert.deepEqual(JSON.parse(String(init?.body)), { name: request.name, version: request.version,
        reference_ids: request.referenceIds, capabilities: [] });
      if (++calls === 1) return new Response("{}", { status: 401 });
      return new Response(JSON.stringify(response()), { headers: { "Content-Type": "application/json" } });
    } });
  assert.equal((await client.getSkillReferences(request)).references[0].body, body);
  assert.deepEqual(refreshes, [undefined, true]);
});

test("reference gateway rejects altered hashes, reordered, skipped, stale or expired results", async () => {
  const mutations: Array<(value: SkillReferenceGatewayResult) => void> = [
    value => { value.references[0].body += "changed"; },
    value => { value.references[0].id = "shared.source-references"; value.remaining_reference_ids = ["shared.hebrew"]; },
    value => { value.remaining_reference_ids = []; },
    value => { value.version = "0.0.0"; },
    value => { value.name = "editorlm-corpus"; },
    value => { value.expiresAt = new Date(0).toISOString(); },
  ];
  for (const mutate of mutations) {
    const value = response(); mutate(value);
    const client = new SkillGatewayClient({ serviceUrl: "https://skills.editorlm.example/",
      sessionProvider: { getActiveAccessToken: async () => "token" },
      fetchImplementation: async () => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } }) });
    await assert.rejects(client.getSkillReferences(request));
  }
});
