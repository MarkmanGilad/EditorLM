import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { withRegistryLock } from "../src/sources/sourceRegistry.js";
import { readTranscriptionSettings, setDefaultTranscriptionProvider, transcriptionSettingsPath } from "../src/transcription/transcriptionSettings.js";
import { readProjectCapabilities, writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { cancelPendingTranscriptions } from "../src/transcription/transcriptionTools.js";
import { initializeTestProject } from "./projectFixture.js";

for (const from of ["openai", "azure"] as const) {
  const to = from === "openai" ? "azure" : "openai";
  test("reject a stale order after writing the temporary file and before rename from " + from, async t => {
    const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-order-owner-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await setDefaultTranscriptionProvider(root, from);
    const file = transcriptionSettingsPath(root);
    const initial = await fs.readFile(file);
    for (const fail of ["before", "during", "throw"]) {
      let checks = 0;
      await assert.rejects(setDefaultTranscriptionProvider(root, to, from, () => {
        if (++checks === 1) return fail !== "before";
        if (fail === "throw") throw Error("lost-owner");
        return false;
      }), /stale_write|transcription_preference_changed|lost-owner/);
      assert.equal(checks, fail === "before" ? 1 : 2);
      assert.deepEqual(await fs.readFile(file), initial);
      assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
    }
    assert.equal((await setDefaultTranscriptionProvider(root, to, from, () => true)).defaultProvider, to);
    assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
  });
}

// The compiled bridge, managed service, registry lock and atomic settings write are real.
// Only the window, usage and connection context are local stand-ins.
test("set_transcription_provider rechecks project and agent after contention on the real registry lock", { timeout: 20_000 }, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-order-bridge-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await initializeTestProject(root);
  const previous = await readProjectCapabilities(root);
  const projectState = require("../src/capabilities/projectState.js");
  const compiled = await fs.readFile(require.resolve("../src/integrations/editorLmBridge.js"), "utf8");
  const workspace = { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: root } }] };
  const from = compiled.indexOf("async function handleBridgeLine(");
  assert.ok(from >= 0);
  const env: Record<string, unknown> = {
    path, vscode: { workspace }, cloudIdleSession_js_1: { cloudIdleSession: () => undefined },
    usageConsent_js_1: { hasUsageConsent: async () => true }, projectState_js_1: projectState,
    publicError_js_1: { publicError: () => ({}), fallbackErrorDiagnostic: () => undefined },
    interfaceLocale_js_1: { getInterfaceLocale: () => "en" }, exports: {},
  };
  for (const unit of ["integrations/bridgeSecurity", "shared/workspaceIdentity", "gateway/managedReadDeadline",
    "project/projectMigrationGate", "core/agentHosts", "tools/managedToolService", "transcription/transcriptionTools"])
    env[unit.split("/").at(-1) + "_js_1"] = require("../src/" + unit + ".js");
  const handle = runInNewContext(compiled.slice(from) + ";handleBridgeLine", env);
  const actual = require("node:fs/promises") as typeof fs;
  const mkdir = actual.mkdir;
  const lock = path.join(root, ".editorlm", "state", "source-registry.lock");
  let waiting: (() => void) | undefined;
  t.mock.method(actual, "mkdir", (file: string, options?: object) => {
    if (file === lock) waiting?.();
    return mkdir(file, options);
  });
  for (const change of ["project", "host", "trust", "account", "disconnect", "cancel", "ok"]) {
    workspace.workspaceFolders[0].uri.fsPath = root;
    workspace.isTrusted = true;
    await writeProjectCapabilities(root, previous);
    const controller = new AbortController();
    let connected = true;
    const line = JSON.stringify({ secret: "local-fixture", method: "managed_tool", host: "codex", projectRoot: root,
      params: { operation: "set_transcription_provider", provider: "azure" } });
    let result!: Promise<{ ok: boolean; value?: unknown; error?: unknown }>;
    await withRegistryLock(root, async () => {
      const entered = new Promise<void>(resolve => { waiting = resolve; });
      result = handle(line, "local-fixture", {}, {}, async () => {}, controller.signal, () => connected)
        .then((value: unknown) => ({ ok: true, value }), (error: unknown) => ({ ok: false, error }));
      await Promise.race([entered, result.then(value => { throw value.error ?? Error("write did not wait for the lock"); })]);
      waiting = undefined;
      if (change === "project") workspace.workspaceFolders[0].uri.fsPath = path.join(root, "other");
      if (change === "host") await writeProjectCapabilities(root, { ...previous, hosts: ["claude-code"] });
      if (change === "trust") workspace.isTrusted = false;
      if (change === "account") cancelPendingTranscriptions();
      if (change === "disconnect") connected = false;
      if (change === "cancel") controller.abort();
    });
    const outcome = await result;
    assert.equal(outcome.ok, change === "ok", change + " " + String(outcome.error ?? ""));
    const settings = await readTranscriptionSettings(root);
    assert.equal(settings.defaultProvider, change === "ok" ? "azure" : "openai", change);
    assert.deepEqual(settings.activeBySource, {});
    if (change !== "ok") await assert.rejects(fs.stat(transcriptionSettingsPath(root)), { code: "ENOENT" });
  }
});
