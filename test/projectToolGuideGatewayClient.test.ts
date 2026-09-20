import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ProjectToolGuideGatewayClient } from "../src/gateway/projectToolGuideGatewayClient.js";

const request = { platform: "windows" as const, clientVersion: "1.3.5", requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff" };

test("project-tool-guide client sends only its platform and validates the protected response", async () => {
  let body = "unexpected";
  const guideBody = "# Protected tool guide\n";
  const client = new ProjectToolGuideGatewayClient({
    serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async () => "account-token" },
    fetchImplementation: async (_url, init) => {
      body = String(init?.body);
      return new Response(JSON.stringify({
        context: { host: "codex", capabilities: [] },
        droppedCapabilities: [],
        topic: null,
        version: "1.0.74",
        minimumClientVersion: "1.3.5",
        sha256: createHash("sha256").update(guideBody).digest("hex"),
        body: guideBody,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        requestId: request.requestId,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });

  assert.equal((await client.getProjectToolGuide(request)).body, guideBody);
  assert.equal(body, '{"platform":"windows","host":"codex","capabilities":[]}');
});

test("project-tool-guide client requests one named topic and rejects a mismatched response", async () => {
  const guideBody = "# Protected PDF topic\n";
  let body = "";
  const client = new ProjectToolGuideGatewayClient({
    serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async () => "account-token" },
    fetchImplementation: async (_url, init) => {
      body = String(init?.body);
      return new Response(JSON.stringify({
        context: { host: "codex", capabilities: [] }, droppedCapabilities: [], topic: "pdf-review",
        version: "1.0.0", minimumClientVersion: "2.4.4",
        sha256: createHash("sha256").update(guideBody).digest("hex"), body: guideBody,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), requestId: request.requestId,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal((await client.getProjectToolGuide({ ...request, clientVersion: "2.4.4", topic: "pdf-review" })).topic, "pdf-review");
  assert.equal(body, '{"platform":"windows","topic":"pdf-review","host":"codex","capabilities":[]}');
});
