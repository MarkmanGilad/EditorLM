import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { agentHostIds } from "../src/core/agentHosts.js";

test("every tool call by an unselected host repeats connection guidance without a bridge or side effects", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-unselected-host-"));
  try {
    await mkdir(join(root, ".editorlm/state"), { recursive: true });
    for (const host of agentHostIds) {
      const selected = agentHostIds.find(other => other !== host)!;
      await writeFile(join(root, ".editorlm/state/capabilities.json"), JSON.stringify({ schemaVersion: 1, hosts: [selected], enabled: {} }));
      const child = spawn(process.execPath, [resolve("out/src/mcp/server.js"), "--bridge-registry", join(root, "absent-bridge"),
        "--project-root", root, "--agent-host", host], { windowsHide: true, stdio: "pipe" });
      const lines = createInterface({ input: child.stdout });
      let next = 0;
      const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
      lines.on("line", line => {
        const result = JSON.parse(line); const waiter = pending.get(result.id);
        if (waiter) { pending.delete(result.id); waiter.resolve(result); }
      });
      child.stderr.resume();
      child.on("error", error => { for (const waiter of pending.values()) waiter.reject(error); });
      child.on("exit", () => { for (const waiter of pending.values()) waiter.reject(Error("MCP exited before reply")); });
      const request = (method: string, params?: unknown): Promise<any> => new Promise((resolveReply, reject) => {
        const id = ++next;
        const timer = setTimeout(() => { pending.delete(id); reject(Error("MCP response timeout")); }, 10000);
        pending.set(id, { resolve: value => { clearTimeout(timer); resolveReply(value); }, reject: error => { clearTimeout(timer); reject(error); } });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
      try {
        assert.ok((await request("initialize")).result);
        const listed = await request("tools/list");
        assert.ok(listed.result.tools.length >= 28);
        // Include the optional medical tool even though discovery has no live bridge.
        const names = [...new Set<string>([...listed.result.tools.map((tool: { name: string }) => tool.name), "search_impairment_schedule"])];
        for (let attempt = 0; attempt < 2; attempt++) for (const name of names) {
          const reply = await request("tools/call", { name, arguments: {} });
          assert.equal(reply.error?.data?.editorlmCode, "capability_provider_not_enabled", `${host}:${name}:${attempt}`);
          assert.match(reply.error.message, /not connected to EditorLM/);
          assert.match(reply.error.message, /Open EditorLM settings and select this agent/);
          assert.equal(reply.result, undefined);
        }
        assert.deepEqual(await readdir(root), [".editorlm"]);
        assert.deepEqual(await readdir(join(root, ".editorlm")), ["state"]);
      } finally {
        lines.close(); child.stdin.destroy();
        const stopped = new Promise<void>(done => child.once("close", () => done()));
        child.kill(); await stopped;
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
