import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { EmbeddingBridgeError } from "../src/embedding/embeddingService.js";
import { EditorLmEmbeddingGatewayHttpError } from "../src/gateway/embeddingGatewayClient.js";

// Execute the real native adapter with synthetic workspace/account boundaries.
test("automatic native bridge preserves safe gateway status and diagnostics, and respects trust and account changes", async () => {
  const source = await readFile("out/src/integrations/editorLmBridge.js", "utf8");
  const file = ts.createSourceFile("fixture.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "localEmbeddingBridge");
  assert.ok(declaration);
  let trusted = true, active = true, calls = 0;
  let failure: Error = new EditorLmEmbeddingGatewayHttpError(502, "embedding_unavailable", "safe failure",
    { stage: "provider_request", providerStatus: 401 });
  const context = { cloudIdleSession_js_1: { cloudIdleSession: () => undefined },
    Error, // Match the extension host realm for its instanceof Error check.
    vscode: { workspace: { get isTrusted() { return trusted; } } },
    getLocalWorkspaceMatch: () => active,
    embeddingService_js_1: { EmbeddingBridgeError },
    embeddingGatewayClient_js_1: { EditorLmEmbeddingGatewayHttpError },
    handleWorkspaceBridgeRequest: async () => { calls++; throw failure; },
  };
  const makeBridge = runInNewContext(`${declaration.getText(file)}; localEmbeddingBridge`, context);
  const bridge = makeBridge({}, {});
  await assert.rejects(bridge.accountSnapshot("fixture"), (error: unknown) => {
    assert.ok(error instanceof EmbeddingBridgeError);
    assert.equal(error.code, "embedding_unavailable"); assert.equal(error.httpStatus, 502);
    assert.deepEqual(error.diagnostic, { stage: "provider_request", providerStatus: 401 });
    return true;
  });
  trusted = false;
  await assert.rejects(bridge.accountSnapshot("fixture"), (error: any) => error.code === "maintenance_paused");
  assert.equal(calls, 1);
  trusted = true; active = false;
  await assert.rejects(bridge.accountSnapshot("fixture"), (error: any) => error.code === "maintenance_paused");
  assert.equal(calls, 1);
  active = true; failure = new Error("editorlm_account_changed");
  await assert.rejects(bridge.accountSnapshot("fixture"), (error: any) => error.code === "authentication_required");
  failure = new Error("editorlm_account_unavailable");
  await assert.rejects(bridge.accountSnapshot("fixture"), (error: any) => error.code === "account_service_unavailable");
});
