import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { CapabilityManager } from "../src/capabilities/manager.js";
import { CapabilityContractError, type CapabilityRelease } from "../src/capabilities/contracts.js";
import { installationFailure, installationFailureMessage, installationStep } from "../src/shared/installationDiagnostics.js";

const release: CapabilityRelease = { schemaVersion: 1, keyId: "test", id: "provider.codex", version: "1.0.0", category: "provider",
  minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "Codex", description: "Test" } },
  targets: [{ os: "win32", arch: "x64" }], dependencies: [], components: [{ type: "provider", handlerVersion: 1, config: { host: "codex" } }], assets: [] };

test("failed first registration retains actionable diagnostics through rollback and successful retry without leaking private exception text", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-install-diagnostic-"));
  let fail = true, rolledBack = false;
  const manager = new CapabilityManager({ root, scope: "fixture", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["provider@1", { validate: async () => {},
      apply: async () => installationStep("codex.registration", async () => {
        if (fail) throw Object.assign(Error("EPERM: rename C:/private/config.toml?token=SECRET"), { code: "EPERM", syscall: "rename", path: "private" });
        return {};
      }), rollback: async id => {
        const beforeRollback = JSON.parse(await readFile(join(root, "transactions", `${id}.json`), "utf8"));
        assert.equal(beforeRollback.failures[0].systemCode, "EPERM");
        rolledBack = true;
      } }]]) });
  try {
    const operation = await manager.install([{ id: release.id }], "first-failure");
    const failed = await manager.settled(operation.operationId);
    assert.equal(failed.state, "failed");
    assert.equal(rolledBack, true);
    assert.equal(failed.error, "capability_installation_failed");
    assert.equal(failed.failures?.[0].step, "codex.registration");
    assert.match(installationFailureMessage(failed.failures![0]), /save tool configuration.*EPERM.*rename/);
    assert.doesNotMatch(JSON.stringify(failed), /private|SECRET|config.toml/);
    fail = false;
    await manager.resume(operation.operationId);
    const success = await manager.settled(operation.operationId);
    assert.equal(success.state, "completed");
    assert.equal(success.error, undefined);
    assert.deepEqual(success.failures, failed.failures);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("extension errors retain classification and safe system cause while arbitrary text stays private", async () => {
  const cause = Object.assign(Error("Authorization: Bearer SECRET"), { code: "ECONNRESET", syscall: "connect" });
  const pending = new CapabilityContractError("provider_installation_pending", { cause });
  await assert.rejects(installationStep("codex.extension", async () => { throw pending; }), error => error === pending);
  const detail = installationFailure(pending, "applying");
  assert.equal(detail.reason, "provider_installation_pending");
  assert.equal(detail.systemCode, "ECONNRESET");
  assert.equal(detail.step, "codex.extension");
  assert.doesNotMatch(JSON.stringify(detail), /SECRET|Authorization/);
  const untrusted = installationFailure(Object.assign(Error("SECRET"), { code: "SECRET", syscall: "SECRET" }), "applying");
  assert.doesNotMatch(JSON.stringify(untrusted), /SECRET/);
});

test("real Codex registration identifies first-run runtime failure and verification mismatch", async () => {
  const sourcePath = resolve("out/src/integrations/codexMcpRegistration.js");
  const source = await readFile(sourcePath, "utf8"), nativeRequire = createRequire(sourcePath);
  for (const stage of ["runtime", "node", "registration", "verification", "state"] as const) {
    const fault = Object.assign(Error("private registration failure"), { code: "EBUSY", syscall: "rename" });
    const maybeFail = async (at: string) => { if (stage === at) throw fault; };
    const module = { exports: {} as { enableEditorLmMcp(context: unknown, registry: string): Promise<unknown> } };
    const dependencies: Record<string, unknown> = {
      vscode: { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: resolve("fixture") } }] } },
      "node:fs/promises": { readFile: async () => "fixture configuration" },
      "../core/usageConsent.js": { hasUsageConsent: async () => true, missingHostConsent: async () => [] },
      "../capabilities/projectState.js": { readProjectCapabilities: async () => ({ hosts: ["codex"], enabled: {} }) },
      "./mcpRuntime.js": { installMcpRuntime: async () => { await maybeFail("runtime"); return { serverPath: "server", changed: false }; } },
      "./nodeRuntime.js": { findSqliteCapableNodeRuntime: async () => { await maybeFail("node"); return process.execPath; } },
      "./registrationInventory.js": { trackRegistration: async (_entry: unknown, apply: () => Promise<unknown>) => apply() },
      "./codexMcpOwnership.js": { existingTagPolicy: async () => undefined, updateOwnedCodexRegistration: async () => { await maybeFail("registration"); return true; } },
      "./codexMcpConfig.js": { legacyEditorLmBridgeRegistryPaths: () => [], hasCompleteEditorLmMcpRegistration: () => stage !== "verification" },
    };
    runInNewContext(source, { module, exports: module.exports, Error, process: { env: { CODEX_HOME: resolve("fixture") } },
      require: (id: string) => dependencies[id] ?? nativeRequire(id) });
    await assert.rejects(module.exports.enableEditorLmMcp({ extensionPath: "extension", globalStorageUri: { fsPath: "storage" },
      globalState: { update: async () => maybeFail("state") } }, "registry"), error => {
      const failure = installationFailure(error, "applying");
      assert.equal(failure.step, `codex.${stage}`);
      if (stage === "verification") assert.equal(failure.reason, "codex_mcp_verification_failed");
      else assert.equal(failure.systemCode, "EBUSY");
      assert.doesNotMatch(JSON.stringify(failure), /private registration failure/);
      return true;
    });
  }
});
