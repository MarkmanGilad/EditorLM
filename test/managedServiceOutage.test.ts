import assert from "node:assert/strict";
import test from "node:test";
import { SkillGatewayClient } from "../src/gateway/skillGatewayClient.js";
import { ProjectWorkflowGatewayClient } from "../src/gateway/projectWorkflowGatewayClient.js";
import { ImpairmentScheduleGatewayClient } from "../src/gateway/impairmentScheduleGatewayClient.js";
import { EditorLmEmbeddingGatewayClient } from "../src/gateway/embeddingGatewayClient.js";
import { ManagedServiceUnavailableError } from "../src/gateway/managedServiceTransport.js";
import { EmbeddingBridgeError } from "../src/embedding/embeddingService.js";
import { publicError } from "../src/shared/publicError.js";
import { withManagedReadDeadline, managedReadOperation, managedReadSignal, MANAGED_READ_TIMEOUT_MS, MANAGED_READ_BRIDGE_TIMEOUT_MS } from "../src/gateway/managedReadDeadline.js";
import { transportOptions } from "../src/gateway/transportPolicy.js";
import { CapabilityGatewayClient, CapabilityServiceUnavailableError } from "../src/gateway/capabilityGatewayClient.js";
import { setTimeout as pause } from "node:timers/promises";
import { readFile } from "node:fs/promises";

const request = { requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff", clientVersion: "1.4.3" };
const sessionProvider = { getActiveAccessToken: async () => "synthetic-token" };
const operations = ["skill", "workflow", "reference", "schedule"] as const;

function read(operation: typeof operations[number], fetchImplementation: typeof fetch,
  session = sessionProvider): Promise<unknown> {
  const options = { serviceUrl: "https://skills.editorlm.com", sessionProvider: session, fetchImplementation };
  switch (operation) {
    case "skill": return new SkillGatewayClient(options).getSkill({ ...request, name: "editorlm-draft" });
    case "workflow": return new ProjectWorkflowGatewayClient(options).getProjectWorkflow(request);
    case "reference": return new SkillGatewayClient(options).getSkillReferences({ ...request, name: "editorlm-draft", version: "9.0.0", referenceIds: ["shared.hebrew"], capabilities: [] });
    case "schedule": return new ImpairmentScheduleGatewayClient(options).lookup({ ...request, query: "synthetic" });
  }
}

for (const operation of operations) {
  test(`${operation}: unavailable transport and server responses give localized, scoped guidance without retry`, async () => {
    for (const failure of ["network", "timeout", "body", 408, 500, 502, 503, 504] as const) {
      let calls = 0;
      await assert.rejects(read(operation, async () => {
        calls++;
        if (failure === "network") throw new TypeError("private-host.example synthetic-token C:\\private");
        if (failure === "timeout") throw new DOMException("private diagnostics", "TimeoutError");
        if (failure === "body") return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("private-stream")); } }));
        return new Response("<html>private-host.example synthetic-token</html>", { status: failure });
      }), error => {
        assert.ok(error instanceof ManagedServiceUnavailableError);
        const english = publicError(error, "tool_error");
        assert.match(english.message, operation === "schedule" ? /schedule lookup/ : /Managed guidance/);
        assert.match(english.message, /project, documents and local index are unchanged/);
        assert.match(english.message, /This request used no tokens and incurred no charge/);
        assert.match(english.message, /Try again in a few minutes/);
        assert.doesNotMatch(english.message, /private|synthetic-token|50[0-9]|HTTP|Render|Supabase/);
        const hebrew = publicError(error, "bridge_error", "he");
        assert.match(hebrew.message, operation === "schedule" ? /לוח הליקויים/ : /ההנחיות המנוהלות/);
        assert.match(hebrew.message, /לא ניצלה טוקנים ולא חויבה/);
        assert.match(hebrew.message, /נסו שוב בעוד מספר דקות/);
        // The authenticated IPC hop must retain the chosen language in MCP output.
        const wire = JSON.parse(JSON.stringify(hebrew));
        assert.deepEqual(publicError(new EmbeddingBridgeError(wire.code, wire.message), "tool_error"), hebrew);
        assert.equal(publicError(error, "tool_error", "fr").message, english.message);
        return true;
      });
      assert.equal(calls, 1);
    }
  });

  test(`${operation}: auth, account, rate and response-validation failures are not mislabeled as outages`, async () => {
    for (const [status, code] of [[401, "unauthenticated"], [403, "account_suspended"], [403, "email_not_verified"],
      [403, "capability_entitlement_required"], [409, "client_update_required"], [429, "rate_limited"]] as const) {
      let calls = 0;
      await assert.rejects(read(operation, async () => { calls++; return Response.json({ error: code }, { status }); }), error => {
        assert.ok(!(error instanceof ManagedServiceUnavailableError));
        const result = publicError(error, "tool_error", "he");
        assert.equal(result.code, code);
        assert.doesNotMatch(result.message, /no charge|no tokens|לא חויבה|temporarily unavailable/);
        return true;
      });
      assert.equal(calls, status === 401 ? 2 : 1);
    }
    await assert.rejects(read(operation, async () => { throw Error("must not fetch"); }, {
      getActiveAccessToken: async () => { throw Error("editorlm_account_refresh_busy"); },
    }), error => !(error instanceof ManagedServiceUnavailableError) && publicError(error, "tool_error").code === "editorlm_account_refresh_busy");
    await assert.rejects(read(operation, async () => new Response("not JSON", { headers: { "Content-Type": "application/json" } })), SyntaxError);
    await assert.rejects(read(operation, async () => Response.json({})), error => !(error instanceof ManagedServiceUnavailableError));
  });
}

test("embedding failures and spoofed managed error codes never acquire a no-charge promise", async () => {
  for (const failure of ["network", "managed_guidance_unavailable", "settlement_pending", "allowance_exhausted"] as const) {
    const client = new EditorLmEmbeddingGatewayClient({ gatewayUrl: "https://kggaqypblwbpttlovtns.supabase.co", publishableKey: "public",
      sessionProvider, fetchImplementation: async () => {
        if (failure === "network") throw new TypeError("fetch failed");
        return Response.json({ error: failure }, { status: 503 });
      } });
    await assert.rejects(client.embed({ requestId: request.requestId, model: "text-embedding-3-large", chunks: ["synthetic"] }), error => {
      assert.ok(!(error instanceof ManagedServiceUnavailableError));
      assert.doesNotMatch(publicError(error, "tool_error").message, /no charge|no tokens|לא חויבה/);
      return true;
    });
  }
});

test("one managed-read deadline cancels body reads while concurrent requests remain isolated", async () => {
  let failedSignal: AbortSignal | undefined;
  let independentSignal: AbortSignal | undefined;
  const pending = withManagedReadDeadline("guidance", () => read("skill", async (_url, init) => {
    failedSignal = init!.signal!;
    return new Response(new ReadableStream({ start(controller) {
      failedSignal!.addEventListener("abort", () => controller.error(failedSignal!.reason), { once: true });
    } }));
  }), 15);
  const independent = withManagedReadDeadline("schedule", async () => {
    independentSignal = transportOptions().signal!;
    await pause(35);
    assert.equal(independentSignal.aborted, false);
    return "unrelated read completed";
  }, 2000);
  await assert.rejects(pending, error => error instanceof ManagedServiceUnavailableError && error.operation === "guidance");
  assert.equal(failedSignal?.aborted, true);
  assert.equal(await independent, "unrelated read completed");
  assert.notEqual(failedSignal, independentSignal);
  assert.equal(managedReadSignal(), undefined);
  assert.equal(transportOptions().signal!.aborted, false);
});

test("expired shared-account waiting cannot issue a late managed HTTP call or replace an auth error", async () => {
  let finishRefresh!: (token: string) => void;
  const refresh = new Promise<string>(resolve => { finishRefresh = resolve; });
  let calls = 0;
  await assert.rejects(withManagedReadDeadline("guidance", () => read("skill", async () => {
    calls++; return Response.json({});
  }, { getActiveAccessToken: () => refresh }), 10), ManagedServiceUnavailableError);
  finishRefresh("late synthetic token");
  await pause(10);
  assert.equal(calls, 0);
  const authError = new Error("editorlm_account_refresh_busy");
  await assert.rejects(withManagedReadDeadline("guidance", async () => { throw authError; }), error => error === authError);
});

test("capability transport failures have a typed identity without relabeling denial or malformed data", async () => {
  for (const failure of ["network", "body", 408, 500, 503, 403, 429, "invalid-json", "spoofed"] as const) {
    let calls = 0;
    const client = new CapabilityGatewayClient({ serviceUrl: "https://skills.editorlm.com", sessionProvider,
      trustedKeys: new Map(), target: { os: "win32", arch: "x64", clientVersion: "1.4.3" },
      fetchImplementation: async () => {
        calls++;
        if (failure === "network") throw new TypeError("synthetic-secret private-host");
        if (failure === "body") return new Response(new ReadableStream({ start(controller) { controller.error(new Error("synthetic-secret")); } }), { headers: { "Content-Type": "application/json" } });
        if (failure === "invalid-json") return new Response("not json", { headers: { "Content-Type": "application/json" } });
        if (failure === "spoofed") return Response.json({ error: "capability_service_unavailable" }, { status: 400 });
        return Response.json({ error: failure === 403 ? "capability_release_revoked" : failure === 429 ? "rate_limited" : "private-diagnostics" }, { status: failure });
      } });
    await assert.rejects(client.catalog(), error => {
      const unavailable = ["network", "body", 408, 500, 503].includes(failure);
      assert.equal(error instanceof CapabilityServiceUnavailableError, unavailable);
      assert.doesNotMatch(publicError(error, "tool_error").message, /synthetic-secret|private-host|private-diagnostics|no charge/);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("only non-billable read methods acquire the shared deadline and IPC leaves a response margin", async () => {
  assert.equal(MANAGED_READ_TIMEOUT_MS, 150_000);
  assert.equal(MANAGED_READ_BRIDGE_TIMEOUT_MS, MANAGED_READ_TIMEOUT_MS + 5000);
  for (const method of ["get_skill", "get_project_workflow", "get_skill_reference"]) assert.equal(managedReadOperation(method), "guidance");
  for (const method of ["lookup_impairment_schedule", "extract_law_provision"]) assert.equal(managedReadOperation(method), "schedule");
  for (const method of ["embed", "managed_tool", "manage_capabilities", "account_snapshot", undefined]) assert.equal(managedReadOperation(method), undefined);
  const bridge = await readFile("src/integrations/editorLmBridge.ts", "utf8");
  // Keep the deadline on the request itself. A saved-tag read checks access
  // once more after the result is available and before it leaves the bridge.
  assert.match(bridge, /const result = await \(operation \? withManagedReadDeadline\(operation, run\) : run\(\)\);/);
  assert.match(bridge, /sameTagProject = pinTagProject\(workspace\);/);
  assert.match(bridge, /if \(sameTagProject\) \{\s*await checkTagReader\(workspace, request\.host\);[\s\S]*?if \(!sameTagProject\(\)\) throw codedError\("workspace_mismatch", [^\n]+;\s*\}\s*return result;/);
  const client = await readFile("src/mcp/bridgeClient.ts", "utf8");
  assert.match(client, /managedReadOperation\(method\) \? MANAGED_READ_BRIDGE_TIMEOUT_MS/);
});
