import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ProjectWorkflowGatewayClient } from "../src/gateway/projectWorkflowGatewayClient.js";

const request = { clientVersion: "1.3.3", requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff" };

test("project-workflow client sends no project content and validates the protected response", async () => {
  let body = "unexpected";
  const workflowBody = "# Protected workflow\n";
  const client = new ProjectWorkflowGatewayClient({
    serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async () => "account-token" },
    fetchImplementation: async (_url, init) => {
      body = String(init?.body);
      return new Response(JSON.stringify({
        version: "1.0.0",
        minimumClientVersion: "1.3.3",
        sha256: createHash("sha256").update(workflowBody).digest("hex"),
        body: workflowBody,
        expiresAt: "2026-09-03T12:00:00Z",
        requestId: request.requestId,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });

  assert.equal((await client.getProjectWorkflow(request)).body, workflowBody);
  assert.equal(body, "{}");
});