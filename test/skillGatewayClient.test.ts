import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { SkillGatewayClient } from "../src/gateway/skillGatewayClient.js";
import { managedContentMinimumVersions } from "../src/gateway/managedContentCompatibility.js";

const request = {
  name: "editorlm-source-processing",
  clientVersion: "1.2.0",
  requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff",
};

test("skill client sends only the selected name and validates the complete response", async () => {
  let body = "";
  let headers: Record<string, string> = {};
  const skillBody = "# Complete server skill\n";
  const client = new SkillGatewayClient({
    serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async () => "account-token" },
    fetchImplementation: async (_url, init) => {
      body = String(init?.body);
      headers = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({
        name: request.name,
        version: managedContentMinimumVersions[request.name],
        minimumClientVersion: "1.2.0",
        sha256: createHash("sha256").update(skillBody).digest("hex"),
        body: skillBody,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        requestId: request.requestId,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });

  assert.equal((await client.getSkill(request)).body, skillBody);
  assert.deepEqual(JSON.parse(body), { name: request.name });
  assert.equal(headers.Authorization, "Bearer account-token");
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(headers["X-EditorLM-Client-Version"], "1.2.0");
});

test("skill client refreshes once on 401 and rejects malformed or oversized bodies", async () => {
  const refreshes: Array<boolean | undefined> = [];
  let attempt = 0;
  const client = new SkillGatewayClient({
    serviceUrl: "https://skills.editorlm.example",
    sessionProvider: { getActiveAccessToken: async (force) => { refreshes.push(force); return "token"; } },
    fetchImplementation: async () => {
      attempt += 1;
      if (attempt === 1) return new Response("{}", { status: 401 });
      return new Response(JSON.stringify({
        name: request.name,
        version: "1.0.0",
        minimumClientVersion: "1.2.0",
        sha256: "a".repeat(64),
        body: "x".repeat(131_073),
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        requestId: request.requestId,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });
  await assert.rejects(() => client.getSkill(request), /invalid skill response/);
  assert.deepEqual(refreshes, [undefined, true]);
});

test("skill client rejects arbitrary names and project data", async () => {
  const client = new SkillGatewayClient({
    serviceUrl: "https://skills.editorlm.example",
    sessionProvider: { getActiveAccessToken: async () => "token" },
    fetchImplementation: async () => { throw new Error("must not send"); },
  });
  await assert.rejects(() => client.getSkill({ ...request, name: "../../sources/private.pdf" }), /Invalid EditorLM skill name/);
});
