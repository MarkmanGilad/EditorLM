import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { initializeProject } from "../src/project/projectInitializer.js";
import { syncUserSkillEnvelopes } from "../src/project/userSkills.js";

const fixture = "test/fixtures/agentHostBaseline.json";
const timestamp = "2026-09-24T00:00:00.000Z";
const coreSkills = ["corpus", "source-processing", "evidence-assessment", "embedding", "plan", "draft", "document-review", "finalize", "evidence-packet"];
async function captureAssets(hosts: ("codex" | "claude-code")[]) {
  const root = await mkdtemp(join(tmpdir(), "editorlm-host-assets-"));
  try {
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts, pendingReload: false, enabled: {
      "editorlm.core": { version: "1.4.0", enabledAt: timestamp, skills: coreSkills.map(name => ({ name: `editorlm-${name}`, description: `Test declaration for ${name}.` })) },
    } });
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "user Skills", "fixture"), { recursive: true });
    await writeFile(join(root, "user Skills", "fixture", "SKILL.md"), "---\nname: fixture\ndescription: Baseline user skill\n---\n\nUser-owned instructions.\n");
    await syncUserSkillEnvelopes(root, hosts);
    const files: Record<string, string> = {};
    async function visit(relative: string) {
      for (const entry of await readdir(join(root, relative), { withFileTypes: true }).catch(() => [])) {
        const name = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await visit(name);
        else files[name] = (await readFile(join(root, name))).toString("base64");
      }
    }
    for (const directory of [".agents/skills", ".claude/skills"]) await visit(directory);
    for (const name of ["AGENTS.md", "CLAUDE.md", ".editorlm/state/capabilities.json", ".editorlm/state/managed-skill-stubs.json", ".editorlm/state/user-skill-stubs.json", ".editorlm/state/codex-router.sha256", ".editorlm/state/claude-router.sha256"]) {
      const bytes = await readFile(join(root, name)).catch(() => undefined);
      if (bytes) files[name] = bytes.toString("base64");
    }
    return files;
  } finally { await rm(root, { recursive: true, force: true }); }
}
async function captureMcp(host: "codex" | "claude-code" | "github-copilot") {
  const root = await mkdtemp(join(tmpdir(), "editorlm-host-wire-"));
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\editorlm-host-${randomUUID()}` : join(root, "bridge.sock");
  const secret = randomUUID();
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.once("close", () => sockets.delete(socket)); socket.on("error", () => undefined);
    let buffer = ""; socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk; if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer.split("\n")[0]);
      assert.equal(request.secret, secret); assert.equal(request.host, host);
      const body = `# ${request.method}\n\nSynthetic complete body. עברית\n`;
      const hash = (text: string) => createHash("sha256").update(text).digest("hex");
      const common = { version: "1.2.3", minimumClientVersion: "2.3.0", requestId: "fixed-request", expiresAt: "2099-01-01T00:00:00.000Z" };
      let result: unknown;
      if (request.method === "project_capabilities") result = { hosts: [host], enabled: {} };
      else if (request.method === "managed_tool") result = { sourceId: "fixture", text: 'Exact "quote"\nעברית', continuation: { start_line: 17 } };
      else if (request.method === "get_skill_reference") result = { ...common, name: request.params.name, references: [{ id: "shared.source-references", body, sha256: hash(body) }], remaining_reference_ids: [] };
      else result = { ...common, name: request.params.name, body, sha256: hash(body), droppedCapabilities: [] };
      socket.end(JSON.stringify({ ok: true, result }) + "\n");
    });
  });
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await writeFile(join(root, ".editorlm", "state", "capabilities.json"), JSON.stringify({ schemaVersion: 1, hosts: [host], enabled: {}, pendingReload: false }));
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(pipe, resolve); });
    const descriptor = join(root, "bridge.json");
    await writeFile(descriptor, JSON.stringify({ schemaVersion: 2, workspaceRoot: root, pipeName: pipe, secret, expiresAt: "2099-01-01T00:00:00.000Z" }));
    child = spawn(process.execPath, [join(process.cwd(), "out/src/mcp/server.js"), "--bridge", descriptor, "--project-root", root, "--agent-host", host], { cwd: root, windowsHide: true });
    let stderr = ""; child.stderr!.on("data", data => stderr += data);
    const replies = new Map<number, (value: any) => void>();
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", line => { const response = JSON.parse(line); replies.get(response.id)?.(response); });
    let id = 0;
    async function call(method: string, params: unknown) {
      const key = ++id;
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(stderr || "MCP timeout")), 8000);
        replies.set(key, value => { clearTimeout(timer); replies.delete(key); resolve(value); });
        child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: key, method, params }) + "\n");
      });
    }
    await call("initialize", {});
    const output: unknown[] = [];
    for (const [name, args] of [["get_project_workflow", {}], ["get_skill", { name: "editorlm-draft" }], ["get_skill_reference", { name: "editorlm-draft", version: "1.2.3", reference_ids: ["shared.source-references"] }], ["editorlm_read_source_text", { source: "sources/fixture.txt" }]] as const) {
      const response = await call("tools/call", { name, arguments: args });
      assert.equal(response.error, undefined); assert.notEqual(response.result.isError, true, JSON.stringify(response));
      output.push(response);
    }
    lines.close(); return output;
  } finally {
    if (child && child.exitCode === null) { const closed = new Promise(resolve => child!.once("close", resolve)); child.kill(); await closed; }
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}
test("agent-host baseline preserves exact MCP results and generated asset bytes", { timeout: 90_000 }, async () => {
  const capture = async () => ({ assets: await Promise.all([["codex"], ["claude-code"], ["codex", "claude-code"]].map(hosts => captureAssets(hosts as ("codex" | "claude-code")[]))), mcp: await Promise.all([captureMcp("codex"), captureMcp("claude-code")]) });
  const first = await capture();
  if (process.env.EDITORLM_CAPTURE_HOST_BASELINE === "1") {
    await assert.rejects(readFile(fixture), { code: "ENOENT" }, "Never overwrite an existing golden fixture");
    assert.deepEqual(await capture(), first, "Baseline must be stable across two complete captures");
    await writeFile(fixture, JSON.stringify(first, null, 2) + "\n", { flag: "wx" });
  } else {
    const expected = JSON.parse(await readFile(fixture, "utf8"));
    // Preserve the historical capture; apply only Workflow 15's discovery descriptions.
    const amendments = JSON.parse(await readFile("test/fixtures/workflow15Guidance.json", "utf8"));
    for (const assets of expected.assets as Record<string, string>[]) {
      let manifest = Buffer.from(assets[".editorlm/state/managed-skill-stubs.json"]!, "base64").toString();
      for (const name of ["embedding", "evidence-assessment"]) {
        const change = amendments.find((item: { file: string }) => item.file === `skills/${name}/SKILL.md`);
        const before = /^description:.*$/m.exec(change.before)![0], after = /^description:.*$/m.exec(change.after)![0];
        for (const file of Object.keys(assets).filter(file => file.endsWith(`/editorlm-${name}/SKILL.md`))) {
          const body = Buffer.from(assets[file]!, "base64").toString();
          assert.ok(body.includes(before));
          const updated = body.replace(before, after);
          manifest = manifest.replace(createHash("sha256").update(body).digest("hex"), createHash("sha256").update(updated).digest("hex"));
          assets[file] = Buffer.from(updated).toString("base64");
        }
      }
      assets[".editorlm/state/managed-skill-stubs.json"] = Buffer.from(manifest).toString("base64");
      // Apply only the Office documents section appended to the shipped router.
      const router = await readFile("resources/project-shell/AGENTS.md", "utf8");
      const office = router.slice(router.indexOf("\n## Office documents\n"));
      assert.ok(office.startsWith("\n## Office documents\n"));
      for (const [file, digestFile] of [["AGENTS.md", ".editorlm/state/codex-router.sha256"], ["CLAUDE.md", ".editorlm/state/claude-router.sha256"]]) {
        if (!assets[file]) continue;
        const body = Buffer.from(assets[file]!, "base64").toString();
        if (!body.includes("# EditorLM Project Guide")) continue; // An unselected host keeps only the connection notice.
        const updated = body + office;
        assets[file] = Buffer.from(updated).toString("base64");
        if (assets[digestFile]) {
          const digest = Buffer.from(assets[digestFile]!, "base64").toString();
          assets[digestFile] = Buffer.from(digest.replace(createHash("sha256").update(body).digest("hex"), createHash("sha256").update(updated).digest("hex"))).toString("base64");
        }
      }
    }
    assert.deepEqual(first, expected);
  }
});

test("Copilot receives the same complete workflow, skill, reference and source bodies as the full-result host", async () => {
  assert.deepEqual(await captureMcp("github-copilot"), await captureMcp("claude-code"));
});
