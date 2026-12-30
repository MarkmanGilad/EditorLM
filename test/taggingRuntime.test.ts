import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { initializeTestProject } from "./projectFixture.js";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { agentHostIds, agentHosts } from "../src/core/agentHosts.js";
import { installMcpRuntime } from "../src/integrations/mcpRuntime.js";
import { editorLmMcpTools } from "../src/integrations/codexMcpConfig.js";
import { tagDatabase } from "../src/tagging/store.js";
import { randomUUID } from "node:crypto";
import { sandbox, saveExample } from "./taggingFixture.js";

// Retained server → authenticated OS pipe → native dispatcher → real local SQLite.
// Substitute the VS Code workspace, isolated data directory and unrelated integrations only.
test("retained stdio runtimes discover and call both read-only tools in all three host modes", { timeout: 60_000 }, async t => {
  const root = await sandbox(t);
  const project = join(root, "fixture");
  await fs.mkdir(project);
  await initializeTestProject(project);
  const file = "work/סיכום.md";
  await fs.writeFile(join(project, file), "טקסט ייחודי");
  await saveExample(project, file, "ייחודי");
  const before = await fs.readFile(join(project, tagDatabase));
  const capabilities = join(project, ".editorlm", "state", "capabilities.json");
  const original = JSON.parse(await fs.readFile(capabilities, "utf8"));
  const enabled = (hosts: string[]) => fs.writeFile(capabilities, JSON.stringify({ ...original, hosts }));
  const current = { uri: { scheme: "file", fsPath: project } };
  let onRead: (() => void) | undefined;
  let onReturn: (() => void) | undefined;
  let trusted = true;
  const vscode = { workspace: { workspaceFolders: [current],
    get isTrusted() {
      const next = onReturn;
      onReturn = undefined;
      next?.();
      return trusted;
    },
    set isTrusted(value: boolean) { trusted = value; },
    // This getter is evaluated when the real query verifies a document. Initial
    // tool discovery and the bridge's admission checks have already succeeded.
    get textDocuments() {
      const next = onRead;
      onRead = undefined;
      next?.();
      return [];
    },
  } };
  const context = { globalStorageUri: { fsPath: join(root, "data") }, logUri: { fsPath: join(root, "log") },
    globalState: { get: () => "en" }, extensionPath: process.cwd(), extension: { packageJSON: { version: "0.0.1" } } };
  const runtime = await installMcpRuntime(context);
  assert.ok(editorLmMcpTools.includes("editorlm_list_tags") && editorLmMcpTools.includes("editorlm_find_tagged"));

  const mod = require("node:module") as { _load: (...args: any[]) => any };
  const native = mod._load;
  let bridge;
  try {
    mod._load = function(name: string, parent: NodeModule, isMain: boolean) {
      if (name === "vscode") return vscode;
      if (parent.filename.endsWith("editorLmBridge.js")) {
        if (name === "./cloudIdleSession.js") return { cloudIdleSession: () => undefined };
        if (name === "./capabilityIntegration.js") return {};
        if (name === "../core/usageConsent.js") return { editorLmApplicationDataRoot: () => root };
      }
      return native.call(this, name, parent, isMain);
    };
    bridge = require("../src/integrations/editorLmBridge.js") as typeof import("../src/integrations/editorLmBridge.js");
  } finally { mod._load = native; }
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  // Scope the mode switch to this process. No session or provider is opened.
  process.env.EDITORLM_DESKTOP_SESSION_FILE = join(root, "fixture-session.json");
  t.after(() => {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
  });
  const handle = await bridge.startEditorLmBridge(context as any, {} as any, async () => { throw Error("unexpected viewer"); });
  try {
    assert.ok(handle.registryPath.startsWith(root));
    const descriptor = join(handle.registryPath, (await fs.readdir(handle.registryPath))[0]!);
    for (const host of agentHostIds) {
      await enabled([host]);
      const child = spawn(process.execPath, [runtime.serverPath, "--bridge", descriptor, "--project-root", project, "--agent-host", host],
        { cwd: project, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const exited = once(child, "close");
      const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
      let id = 0;
      const call = async (method: string, params: unknown) => {
        const line = once(reader, "line", { signal: AbortSignal.timeout(8_000) });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
        const message = JSON.parse((await line)[0]);
        assert.equal(message.id, id, stderr);
        return message;
      };
      try {
        const catalog = (await call("tools/list", {})).result;
        for (const name of ["editorlm_list_tags", "editorlm_find_tagged"]) {
          assert.ok(catalog.tools.some((e: any) => e.name === name));
          const args = name === "editorlm_list_tags" ? {} : { scope: "passages", passage_tags: ["תמיכה מקצועית"] };
          const { result } = await call("tools/call", { name, arguments: args });
          assert.ok(result && !result.isError, JSON.stringify(result));
          const payload = JSON.parse(result.content[0].text);
          if (agentHosts[host].toolResult === "full") assert.deepEqual(result.structuredContent, payload);
          else assert.equal(result.structuredContent, undefined);
          assert.equal(payload.count, name === "editorlm_list_tags" ? 2 : 1);
          if (name === "editorlm_find_tagged") assert.equal(payload.records[0].row.text, "ייחודי");
          assert.doesNotMatch(JSON.stringify(result), /הערה פנימית/);
        }
        const pending = async (change: () => void, tool = "editorlm_find_tagged") => {
          let reached = false;
          onRead = () => { reached = true; change(); };
          const reply = await call("tools/call", { name:tool, arguments: tool === "editorlm_list_tags" ? {} : {
            scope: "passages", passage_tags: ["תמיכה מקצועית"],
          } });
          assert.equal(reached,true,"change must occur during the tag read");
          assert.ok(reply.error || reply.result?.isError,"an outdated grant cannot release the result");
          assert.doesNotMatch(JSON.stringify(reply), /ייחודי|תמיכה מקצועית|הערה פנימית|work\//);
        };
        await pending(()=> { vscode.workspace.isTrusted = false; });
        vscode.workspace.isTrusted = true;
        await pending(()=> { vscode.workspace.workspaceFolders.push({ uri:{scheme:"file", fsPath:root} }); }, "editorlm_list_tags");
        vscode.workspace.workspaceFolders = [current];
        await pending(()=> { vscode.workspace.workspaceFolders = [{ uri:{ scheme:"file", fsPath:root } }]; });
        vscode.workspace.workspaceFolders = [current];
        await pending(()=>writeFileSync(capabilities,JSON.stringify({ ...original,hosts:agentHostIds.filter(h=>h!==host) })));
        await enabled([host]);
        for (const update of [{ pendingReload:true }, { enabled:{} }]) {
          await pending(()=>writeFileSync(capabilities, JSON.stringify({ ...original, hosts:[host], ...update })));
          await enabled([host]);
        }
        // The query and its SQLite validation have finished. Replace the
        // identity at the very same workspace path during the final trust check.
        const identity = join(project, ".editorlm", "project-identity.json");
        const initial = await fs.readFile(identity, "utf8");
        for (const op of ["editorlm_list_tags", "editorlm_find_tagged"]) {
          let replaced = false;
          try {
            await pending(() => {
              onReturn = () => {
                writeFileSync(identity, JSON.stringify({ ...JSON.parse(initial), id: randomUUID() }));
                replaced = true;
              };
            }, op);
            assert.ok(replaced, "the project must change on return");
          } finally {
            onReturn = undefined;
            writeFileSync(identity, initial);
          }
        }
        const name = "editorlm_list_tags";
        const restored = await call("tools/call", { name, arguments: {} });
        assert.equal(JSON.parse(restored.result.content[0].text).count,2);
        const mismatch = await call("tools/call", { name, arguments: { workspace_root: root } });
        assert.ok(mismatch.error || mismatch.result?.isError);
        vscode.workspace.isTrusted = false;
        const blocked = await call("tools/call", { name, arguments: {} });
        assert.ok(blocked.error || blocked.result?.isError);
        vscode.workspace.isTrusted = true;
        await enabled(agentHostIds.filter(h => h !== host));
        const disabled = await call("tools/call", { name, arguments: {} });
        assert.ok(disabled.error || disabled.result?.isError);
        if (host === agentHostIds.at(-1)) {
          await enabled([host]);
          await pending(() => handle.dispose());
        }
      } finally {
        reader.close();
        child.stdin.end();
        if (child.exitCode === null) child.kill();
        await exited;
      }
    }
    assert.deepEqual(await fs.readFile(join(project, tagDatabase)), before);
  } finally { handle.dispose(); }
});
