import { localGuidanceDirectory, portableGuidanceInvocation, windowsGuidanceLauncher, posixGuidanceLauncher } from "./claudePortableLauncher.js";
import { readClaudeGuidanceConfig } from "./claudeGuidanceRegistration.js";
import { copilotAgentHost } from "../core/agentHosts.js";
import { unhandledAgentHost } from "../core/agentHosts.js";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { addEditorLmMcpSection, editorLmMcpTools } from "./codexMcpConfig.js";
import { existingTagPolicy, ownedCodexSection } from "./codexMcpOwnership.js";
import { claudeMcpRegistration, updateClaudeMcpConfig } from "./claudeMcpConfig.js";
import type { AgentHost } from "../capabilities/projectState.js";

export interface McpSetupCheck {
  command: string;
  server: string;
  registry: string;
  project: string;
  configPath: string;
  medical: boolean;
  timeoutMs?: number;
  verifyNativeRegistration?: () => Promise<boolean>;
}

/** Read back registration, then probe only the trusted EditorLM runtime. Never run a command read from config. */
export async function verifyInstalledHostSetup(host: AgentHost, options: McpSetupCheck): Promise<void> {
  const fail = (reason: string) => Error(`setup_check:${host}:${reason}`);
  let content = "", portableClaude = false, historicalPolicy: string | undefined;
  try {
    if (host !== copilotAgentHost) content = await fs.readFile(options.configPath, "utf8");
    switch (host) {
    case "codex": {
      // Shared Codex registration can include the medical permission for another project.
      const section = ownedCodexSection(content);
      const expected = (medical: boolean) => addEditorLmMcpSection("", options.command, options.server, options.registry, medical).trim();
      if (section !== expected(options.medical) && (options.medical || section !== expected(true))) {
        historicalPolicy = await existingTagPolicy(options.configPath, content, options.command, options.server, options.registry, options.medical);
        if (!historicalPolicy) throw fail("configuration");
      }
      break;
    }
    case "claude-code": {
      const portable = await readClaudeGuidanceConfig(options.project);
      const expected = portable ? { type: "stdio" as const, ...portableGuidanceInvocation("mcp") } : claudeMcpRegistration(options.command, options.server, options.registry, options.project);
      if (portable) {
        portableClaude = true;
        const launcher = process.platform === "win32" ? "claude-guidance.ps1" : "claude-guidance.sh";
        const expectedBody = process.platform === "win32" ? windowsGuidanceLauncher : posixGuidanceLauncher;
        if (await fs.readFile(join(options.project, ".editorlm/tools", launcher), "utf8") !== expectedBody) throw fail("configuration");
        const binding = JSON.parse(await fs.readFile(join(localGuidanceDirectory(options.project), "binding.json"), "utf8"));
        if (binding.node !== options.command || join(binding.loader, "..", "server.js") !== options.server || binding.registry !== options.registry || binding.project !== options.project) throw fail("configuration");
      }
      if (!JSON.parse(content)?.mcpServers?.editorlm) throw fail("configuration");
      // Pure comparison through the ownership guard, without writing the returned content.
      updateClaudeMcpConfig(content, expected);
      break;
    }
    case copilotAgentHost:
      if (!await options.verifyNativeRegistration?.()) throw fail("configuration");
      break;
    default: unhandledAgentHost(host);
    }
  } catch { throw fail("configuration"); }
  try { await fs.access(options.command); await fs.access(options.server); }
  catch { throw fail("runtime"); }
  try { await probeMcpRuntime(host, options, portableClaude); }
  catch (error) {
    const reason = error instanceof Error && ["timeout", "bridge", "tools", "initialize", "launcher"].includes(error.message) ? error.message : "runtime";
    throw fail(reason);
  }
  // Refuse success if another installation edited the registration during the probe.
  if (host === copilotAgentHost) {
    if (!await options.verifyNativeRegistration?.()) throw fail("configuration");
  } else if (await fs.readFile(options.configPath, "utf8") !== content || (historicalPolicy && historicalPolicy !==
      await existingTagPolicy(options.configPath, content, options.command, options.server, options.registry, options.medical))) throw fail("configuration");
}

/** Local stdio only: no assistant login, provider request, tool execution, or readiness receipt. */
export async function probeMcpRuntime(host: AgentHost, options: McpSetupCheck, portableClaude = false): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const invocation = portableClaude ? portableGuidanceInvocation("mcp") : {
      command: options.command, args: [options.server, "--bridge-registry", options.registry, "--agent-host", host, "--project-root", options.project],
    };
    // Keep the real project directory. In particular the portable launcher
    // resolves its relative script there. The bridge uses the original path.
    const longProject = process.platform === "win32" && options.project.length >= 259;
    const cwd = longProject ? toNamespacedPath(options.project) : options.project;
    const child = spawn(invocation.command, invocation.args.map(arg => arg.replace("${CLAUDE_PROJECT_DIR}", options.project)), { cwd, windowsHide: true, stdio: "pipe" });
    let finished = false, output = "", received = 0;
    let phase = 1;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill();
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(() => finish(Error("timeout")), options.timeoutMs ?? 15_000);
    const send = (id: number, method: string, params?: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const failed = () => finish(Error(portableClaude ? "launcher" : "runtime"));
    // A failed Windows spawn can report ENOTCONN separately on each pipe,
    // even after the child has emitted its own error. Always drain all three.
    child.on("error", failed);
    child.on("exit", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    child.stderr.on("error", failed);
    child.stderr.on("data", () => {}); // Drain, but never expose paths, credentials or uncontrolled errors in the UI.
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      received += chunk.length;
      if (received > 1_000_000) { finish(Error("tools")); return; }
      output += chunk;
      let end: number;
      while (!finished && (end = output.indexOf("\n")) >= 0) {
        const line = output.slice(0, end); output = output.slice(end + 1);
        try {
          const reply = JSON.parse(line);
          if (reply.id !== phase) continue;
          if (reply.error) { finish(Error(phase === 3 ? "bridge" : phase === 2 ? "tools" : "initialize")); return; }
          if (phase === 1) {
            if (reply.result?.serverInfo?.name !== "editorlm" || !reply.result?.capabilities?.tools) throw Error("initialize");
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
            phase = 2; send(2, "tools/list");
          } else if (phase === 2) {
            const names = new Set((reply.result?.tools ?? []).map((tool: { name: string }) => tool.name));
            if (![...editorLmMcpTools, ...(options.medical ? ["search_impairment_schedule"] : [])].every(name => names.has(name))) throw Error("tools");
            // tools/list deliberately falls back to core tools when no bridge is available.
            // This strict check must also prove the authenticated project bridge works.
            phase = 3; send(3, "editorlm/setup-check");
          } else {
            if (reply.result?.configured !== true) throw Error("bridge");
            finish();
          }
        } catch (error) { finish(error instanceof Error ? error : Error("runtime")); }
      }
    });
    send(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "editorlm-setup-check", version: "1" } });
  });
}
