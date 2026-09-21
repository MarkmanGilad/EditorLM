import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ProjectWorkflowGatewayClient } from "../src/gateway/projectWorkflowGatewayClient.js";
import { managedContentMinimumVersions } from "../src/gateway/managedContentCompatibility.js";

const request = { clientVersion: "1.3.3", requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff" };

test("project-workflow client sends no project content and validates the protected response", async () => {
  let body = "unexpected";
  const workflowBody = "# Protected workflow\n";
  const context = { host: "claude-code" as const, capabilities: [{ id: "editorlm.core", version: "1.4.0" }] };
  const client = new ProjectWorkflowGatewayClient({
    serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async () => "account-token" },
    fetchImplementation: async (_url, init) => {
      body = String(init?.body);
      return new Response(JSON.stringify({
        context,
        droppedCapabilities: [],
        version: managedContentMinimumVersions.workflow,
        minimumClientVersion: "1.3.3",
        sha256: createHash("sha256").update(workflowBody).digest("hex"),
        body: workflowBody,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        requestId: request.requestId,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });

  assert.equal((await client.getProjectWorkflow({ ...request, ...context })).body, workflowBody);
  assert.deepEqual(JSON.parse(body), context);
});
