import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { refreshManagedProjectAssets } from "../src/project/projectAssets.js";
import { initializeTestProject } from "./projectFixture.js";
import { writeProjectCapabilities, readProjectCapabilities } from "../src/capabilities/projectState.js";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import * as net from "node:net";
import { spawn } from "node:child_process";
import { checkGuidanceText, skillText, referenceText, workflowText } from "../src/shared/guidanceDelivery.js";
import { registerClaudeGuidance, readClaudeGuidanceConfig, nativeSkillCommand } from "../src/integrations/claudeGuidanceRegistration.js";
import { installMcpRuntime } from "../src/integrations/mcpRuntime.js";
const signed = (body: string) => ({ body, sha256: createHash("sha256").update(body).digest("hex"), version: "1.0.32", minimumClientVersion: "2.5.30", expiresAt: "2099-01-01T00:00:00Z", requestId: randomUUID() });

test("decoded delivery enforces UTF-16 workflow and line bounds, including all notices", () => {
  const body = ("x".repeat(94) + "\n").repeat(100);
  assert.equal(body.length, 9500);
  assert.equal(checkGuidanceText(body, true), body);
  assert.throws(() => checkGuidanceText(body + "x", true), /project_workflow_too_large/);
  assert.throws(() => checkGuidanceText(body.slice(0, -1) + "😀", true), /project_workflow_too_large/);
  assert.throws(() => checkGuidanceText("x".repeat(2001)), /guidance_line_too_long/);
  assert.equal(checkGuidanceText("😀".repeat(1000)).length, 2000);
  assert.throws(() => workflowText({ ...signed(body), droppedCapabilities: [{ id: "medical.il-disability", version: "1.0.0", reason: "unavailable" }] }), /project_workflow_too_large/);
});

test("skill identity is stable and reference continuation/order survive text-only delivery", () => {
  const body = "---\nname: draft\n---\n# Draft\nComplete body.\n";
  const skill = { ...signed(body), name: "editorlm-draft" };
  assert.equal(skillText(skill), skillText({ ...skill, requestId: randomUUID() }));
  assert.ok(skillText(skill).endsWith(body));
  assert.doesNotMatch(skillText(skill, true), /name: draft/);
  assert.match(skillText(skill, true), /version: 1.0.32/);
  assert.throws(() => skillText({ ...skill, body: body + "changed" }), /guidance_digest_invalid/);
  const refs = referenceText({ ...signed("unused"), name: skill.name, references: [{ id: "a", ...signed("FIRST") }, { id: "b", ...signed("SECOND") }], remaining_reference_ids: ["c", "d"] });
  assert.ok(refs.indexOf("FIRST") < refs.indexOf("SECOND"));
  assert.match(refs, /remaining_reference_ids: \["c","d"\]/);
});

test("Claude hook registration preserves user hooks, updates once, and removes only its entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm guidance "));
  try {
    await mkdir(join(root, ".claude"));
    const user = { matcher: "startup", hooks: [{ type: "command", command: "user-owned" }] };
    const file = join(root, ".claude/settings.json");
    await writeFile(file, JSON.stringify({ permissions: { deny: ["Bash(rm *)"] }, hooks: { SessionStart: [user] } }));
    const config = { mode: "native" as const, project: root, registry: join(root, "bridge"), node: process.execPath, loader: join(root, "version1/claudeGuidance.js") };
    assert.equal(await registerClaudeGuidance(root, config), true);
    assert.equal(await registerClaudeGuidance(root, config), false);
    assert.equal((await readClaudeGuidanceConfig(root))!.mode, "native");
    let settings = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(settings.hooks.SessionStart[0], user);
    assert.equal(settings.hooks.SessionStart[1].matcher, "startup|resume|clear|compact");
    assert.deepEqual(settings.hooks.SessionStart[1].hooks[0].args.slice(-1), ["--workflow"]);
    await registerClaudeGuidance(root, { ...config, loader: join(root, "version2/claudeGuidance.js") });
    settings = JSON.parse(await readFile(file, "utf8"));
    assert.equal(settings.hooks.SessionStart.length, 2);
    assert.ok(JSON.stringify(settings).includes("version2"));
    assert.ok(!JSON.stringify(settings).includes("version1"));
    assert.ok(nativeSkillCommand(config, "editorlm-draft").includes("--skill"));
    await registerClaudeGuidance(root, { ...config, mode: "mcp" });
    settings = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(settings.hooks.SessionStart, [user]);
    assert.deepEqual(settings.permissions, { deny: ["Bash(rm *)"] });
    await registerClaudeGuidance(root);
    assert.equal(await readClaudeGuidanceConfig(root), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("native loader runs from copied installed runtime and never emits an invalid/partial body", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm native loader "));
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\editorlm-native-${randomUUID()}` : join(root, "bridge.sock");
  const secret = randomUUID();
  let broken = false;
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.once("close", () => sockets.delete(socket)); socket.on("error", () => undefined);
    let buffer = ""; socket.on("data", data => {
      buffer += data; if (!buffer.includes("\n")) return;
      const q = JSON.parse(buffer.split("\n")[0]);
      assert.equal(q.secret, secret); assert.equal(q.host, "claude-code"); assert.equal(q.projectRoot, root);
      const result = { ...signed("# Complete authenticated fixture\n"), name: q.params.name, requestId: q.params.requestId, droppedCapabilities: [] };
      if (broken) result.sha256 = "0".repeat(64);
      socket.end(JSON.stringify({ ok: true, result }) + "\n");
    });
  });
  try {
    await new Promise<void>(resolve => server.listen(pipe, resolve));
    const registry = join(root, "bridge.json");
    await writeFile(registry, JSON.stringify({ schemaVersion: 2, workspaceRoot: root, pipeName: pipe, secret, expiresAt: "2099-01-01T00:00:00Z" }));
    const runtime = await installMcpRuntime({ extensionPath: process.cwd(), globalStorageUri: { fsPath: join(root, "installed") }, extension: { packageJSON: { version: "0.0.1" } } });
    const run = (args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [join(dirname(runtime.serverPath), "claudeGuidance.js"), "--bridge-registry", registry, "--project-root", root, ...args], { windowsHide: true, cwd: root });
      let out = "", err = ""; child.stdout.on("data", data => out += data); child.stderr.on("data", data => err += data);
      child.on("error", reject); child.on("close", code => resolve({ code, out, err }));
    });
    const workflow = await run(["--workflow"]);
    assert.equal(workflow.code, 0, workflow.err);
    assert.equal(JSON.parse(workflow.out).hookSpecificOutput.additionalContext, "# Complete authenticated fixture\n");
    const skill = await run(["--skill", "editorlm-draft"]);
    assert.equal(skill.code, 0, skill.err); assert.match(skill.out, /EditorLM skill: editorlm-draft/);
    broken = true;
    const bad = await run(["--skill", "editorlm-draft"]);
    assert.notEqual(bad.code, 0); assert.equal(bad.out, ""); assert.ok(!bad.err.includes(secret));
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});


test("installed Claude envelopes inject natively and the router avoids duplicate workflow calls", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm native envelopes "));
  try {
    await initializeTestProject(root, { conversation: "English", artifact: "English" });
    const state = await readProjectCapabilities(root); state.hosts = ["claude-code"];
    await writeProjectCapabilities(root, state);
    const config = { mode: "native" as const, project: root, registry: join(root, "bridge"), node: process.execPath, loader: join(root, "installed/claudeGuidance.js") };
    await registerClaudeGuidance(root, config); await refreshManagedProjectAssets(root, 2);
    const envelope = await readFile(join(root, ".claude/skills/editorlm-draft/SKILL.md"), "utf8");
    assert.match(envelope, /!`/); assert.match(envelope, /--skill/); assert.doesNotMatch(envelope, /First call|Call the MCP tool/);
    const router = await readFile(join(root, "CLAUDE.md"), "utf8");
    assert.match(router, /Do not call get_project_workflow again when that body is present/);
    assert.match(router, /If it is missing or the hook failed/);
    await registerClaudeGuidance(root, { ...config, mode: "mcp" }); await refreshManagedProjectAssets(root, 2);
    assert.doesNotMatch(await readFile(join(root, ".claude/skills/editorlm-draft/SKILL.md"), "utf8"), /!`/);
    assert.match(await readFile(join(root, "CLAUDE.md"), "utf8"), /2. Call the MCP tool/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
