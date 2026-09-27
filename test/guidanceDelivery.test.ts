import { persistClaudeMcpRegistration } from "../src/integrations/claudeMcpRegistration.js";
import { localGuidanceDirectory, portableGuidanceInvocation } from "../src/integrations/claudePortableLauncher.js";
import { trackRegistration, cleanupInstallation, removeTrackedRegistration } from "../src/integrations/registrationInventory.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm, cp } from "node:fs/promises";
import { refreshManagedProjectAssets, renderClaudeWorkflowRouter } from "../src/project/projectAssets.js";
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
    assert.deepEqual(settings.hooks.SessionStart[1].hooks[0].args.slice(-1), ["workflow"]);
    await registerClaudeGuidance(root, { ...config, loader: join(root, "version2/claudeGuidance.js") });
    settings = JSON.parse(await readFile(file, "utf8"));
    assert.equal(settings.hooks.SessionStart.length, 2);
    assert.ok(!JSON.stringify(settings).includes("version2"));
    assert.ok(!JSON.stringify(settings).includes("version1"));
    assert.ok(nativeSkillCommand(config, "editorlm-draft").includes("skill"));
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
    assert.match(envelope, /!`/); assert.match(envelope, /editorlm-draft/); assert.doesNotMatch(envelope, /First call|Call the MCP tool/);
    const router = await readFile(join(root, "CLAUDE.md"), "utf8");
    assert.match(router, /Do not call get_project_workflow again when that body is present/);
    assert.match(router, /If it is missing or the hook failed/);
    assert.match(router, /Activate EditorLM skills through Claude's native Skill tool/);
    assert.match(router, /Do not bypass native activation with get_skill/);
    assert.match(router, /do not silently switch delivery paths/);
    await registerClaudeGuidance(root, { ...config, mode: "mcp" }); await refreshManagedProjectAssets(root, 2);
    assert.doesNotMatch(await readFile(join(root, ".claude/skills/editorlm-draft/SKILL.md"), "utf8"), /!`/);
    assert.match(await readFile(join(root, "CLAUDE.md"), "utf8"), /2. Call the MCP tool/);
    assert.doesNotMatch(await readFile(join(root, "CLAUDE.md"), "utf8"), /native Skill tool/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("synced Claude project keeps portable bytes while two machines use separate local runtimes", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm two homes "));
  try {
    const first = join(root, "Gilad/project"), second = join(root, "ASUS/project");
    const localA = join(root, "machine-a/EditorLM/claude-guidance"), localB = join(root, "machine-b/EditorLM/claude-guidance");
    await initializeTestProject(first, { conversation: "English", artifact: "English" });
    const state = await readProjectCapabilities(first); state.hosts = ["claude-code"]; await writeProjectCapabilities(first, state);
    const config = { mode: "native" as const, project: first, registry: join(root, "bridge-a"), node: process.execPath, loader: join(root, "a-loader.js") };
    await writeFile(config.loader, "process.stdout.write('MACHINE_A:' + process.argv.at(-1));");
    await registerClaudeGuidance(first, config, localA); await refreshManagedProjectAssets(first, 2);
    await cp(first, second, { recursive: true });
    const other = { ...config, project: second, registry: join(root, "bridge-b"), loader: join(root, "b-loader.js") };
    await writeFile(other.loader, "process.stdout.write('MACHINE_B:' + process.argv.at(-1));");
    await registerClaudeGuidance(second, other, localB); await refreshManagedProjectAssets(second, 2);
    for (const relative of [".claude/settings.json", ".editorlm/state/claude-guidance.json", ".claude/skills/editorlm-draft/SKILL.md", ".editorlm/tools/claude-guidance.ps1", ".editorlm/tools/claude-guidance.sh"]) {
      const a = await readFile(join(first, relative), "utf8"), b = await readFile(join(second, relative), "utf8");
      assert.equal(a, b, relative); assert.ok(!a.includes(root)); assert.ok(!a.includes(process.execPath));
    }
    assert.equal(JSON.parse(await readFile(join(localGuidanceDirectory(first, localA), "binding.json"), "utf8")).loader, config.loader);
    if (process.platform === "win32") {
      for (const [project, home, expected] of [[first, join(root, "machine-a"), "MACHINE_A:editorlm-draft"], [second, join(root, "machine-b"), "MACHINE_B:editorlm-draft"]]) {
        const invocation = portableGuidanceInvocation("skill", "editorlm-draft");
        const result = await new Promise<{ code: number | null; out: string; err: string }>((accept, reject) => {
          const child = spawn(invocation.command, invocation.args.map(arg => arg.replace("${CLAUDE_PROJECT_DIR}", project)), { cwd: dirname(project), windowsHide: true, env: { ...process.env, LOCALAPPDATA: home } });
          let out = "", err = ""; child.stdout.on("data", b => out += b); child.stderr.on("data", b => err += b); child.on("error", reject); child.on("close", code => accept({ code, out, err }));
        });
        assert.equal(result.code, 0, result.err); assert.equal(result.out, expected);
        await writeFile(join(dirname(config.loader), "server.js"), "process.stdin.pipe(process.stdout);");
        const mcp = portableGuidanceInvocation("mcp");
        const payload = JSON.stringify({ jsonrpc: "2.0", params: { text: "בדיקת עברית" } }) + "\n";
        const echoed = await new Promise<string>((accept, reject) => {
          const child = spawn(mcp.command, mcp.args.map(arg => arg.replace("${CLAUDE_PROJECT_DIR}", project)), { cwd: project, windowsHide: true, env: { ...process.env, LOCALAPPDATA: home } });
          let out = ""; child.stdout.on("data", b => out += b); child.on("error", reject); child.on("close", code => code === 0 ? accept(out) : reject(Error(String(code)))); child.stdin.end(payload);
        });
        assert.equal(echoed.replaceAll("\r\n", "\n"), payload);
      }
    }
    assert.equal(await registerClaudeGuidance(first, config, localA), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("real disable and uninstall paths remove Claude hooks and unchanged skills, preserving user content", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm guidance cleanup "));
  try {
    for (const uninstall of [false, true]) {
      const project = join(root, String(uninstall)), inventory = join(root, "inventory-" + uninstall);
      await initializeTestProject(project, { conversation: "English", artifact: "English" });
      const state = await readProjectCapabilities(project); state.hosts = ["claude-code"]; await writeProjectCapabilities(project, state);
      const user = { matcher: "startup", hooks: [{ type: "command", command: "user-hook" }] };
      await mkdir(join(project, ".claude"), { recursive: true });
      await writeFile(join(project, ".claude/settings.json"), JSON.stringify({ hooks: { SessionStart: [user] }, permissions: { deny: ["Bash(rm *)"] } }));
      const entry = { host: "claude-code" as const, owner: "test", project, extensionPath: join(root, "extension") };
      await trackRegistration(entry, () => registerClaudeGuidance(project, { mode: "native", project, node: process.execPath, loader: join(root, "loader.js"), registry: join(root, "bridge") }), inventory);
      await persistClaudeMcpRegistration(project, { type: "stdio", ...portableGuidanceInvocation("mcp") });
      await refreshManagedProjectAssets(project, 2);
      const edited = join(project, ".claude/skills/editorlm-plan/SKILL.md"); await writeFile(edited, "user edited skill");
      if (uninstall) assert.deepEqual((await cleanupInstallation(entry.extensionPath, inventory)).failures, []);
      else await removeTrackedRegistration(entry.host, entry.owner, inventory);
      const settings = JSON.parse(await readFile(join(project, ".claude/settings.json"), "utf8"));
      assert.deepEqual(settings.hooks.SessionStart, [user]); assert.deepEqual(settings.permissions, { deny: ["Bash(rm *)"] });
      await assert.rejects(readFile(join(project, ".claude/skills/editorlm-draft/SKILL.md")), { code: "ENOENT" });
      assert.equal(await readFile(edited, "utf8"), "user edited skill");
      assert.equal(await readClaudeGuidanceConfig(project), undefined);
      await assert.rejects(readFile(join(localGuidanceDirectory(project), "binding.json")), { code: "ENOENT" });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Claude router rejects a changed or duplicated startup contract", () => {
  assert.throws(() => renderClaudeWorkflowRouter("2. Load the workflow differently."), /claude_workflow_router_template_changed/);
  const line = "2. Call the MCP tool `get_project_workflow` to load the complete cloud-managed project workflow.";
  assert.throws(() => renderClaudeWorkflowRouter(line + "\n" + line), /claude_workflow_router_template_changed/);
});


test("Claude launchers upgrade only receipt-owned bytes and recover interrupted replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm launcher update "));
  const config = { mode: "native" as const, project: root, registry: join(root, "bridge"), node: process.execPath, loader: join(root, "loader.js") };
  const receiptFile = join(root, ".editorlm/state/claude-guidance.json");
  const launcher = join(root, ".editorlm/tools/claude-guidance.ps1");
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  try {
    await registerClaudeGuidance(root, config);
    const current = await readFile(launcher, "utf8");
    const receipt = JSON.parse(await readFile(receiptFile, "utf8"));
    assert.deepEqual(receipt.launcherHashes["claude-guidance.ps1"], [hash(current)]);
    const old = "# previous owned launcher\n";
    await writeFile(launcher, old);
    receipt.launcherHashes["claude-guidance.ps1"] = [hash(old)];
    await writeFile(receiptFile, JSON.stringify(receipt));
    assert.equal(await registerClaudeGuidance(root, config), true);
    assert.equal(await readFile(launcher, "utf8"), current);
    assert.equal(await registerClaudeGuidance(root, config), false);
    // The receipt is committed before replacement: either old or new bytes can remain after interruption.
    for (const remaining of [old, current]) {
      receipt.launcherHashes["claude-guidance.ps1"] = [hash(old), hash(current)];
      await writeFile(receiptFile, JSON.stringify(receipt)); await writeFile(launcher, remaining);
      await registerClaudeGuidance(root, config);
      assert.equal(await readFile(launcher, "utf8"), current);
      assert.deepEqual(JSON.parse(await readFile(receiptFile, "utf8")).launcherHashes["claude-guidance.ps1"], [hash(current)]);
    }
    await registerClaudeGuidance(root);
    await registerClaudeGuidance(root, config);
    assert.equal(await readFile(launcher, "utf8"), current);
    await writeFile(launcher, "# user edit");
    await assert.rejects(registerClaudeGuidance(root, config), /claude_guidance_launcher_modified/);
    assert.equal(await readFile(launcher, "utf8"), "# user edit");
  } finally { await registerClaudeGuidance(root).catch(() => undefined); await rm(root, { recursive: true, force: true }); }
});
