#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { LocalExtensionBridgeClient } from "./bridgeClient.js";
import { clientVersion } from "../core/clientVersion.js";
import { skillText, workflowText } from "../shared/guidanceDelivery.js";

/** Native adapter only; authentication and project/host authorization remain in the existing bridge. */
export async function loadClaudeGuidance(args: string[]): Promise<string> {
  const option = (name: string): string => {
    const positions = args.flatMap((arg, i) => arg === name ? [i] : []);
    if (positions.length !== 1 || !args[positions[0] + 1]) throw new Error("guidance_arguments_invalid");
    return args[positions[0] + 1];
  };
  const suppliedProject = option("--project-root"), suppliedRegistry = option("--bridge-registry");
  if (!isAbsolute(suppliedProject) || !isAbsolute(suppliedRegistry)) throw new Error("guidance_arguments_invalid");
  const project = resolve(suppliedProject), registry = resolve(suppliedRegistry);
  if (!isAbsolute(project) || !isAbsolute(registry)) throw new Error("guidance_arguments_invalid");
  const bridge = new LocalExtensionBridgeClient(registry, "claude-code");
  const request = { clientVersion: clientVersion(), requestId: randomUUID() };
  if (args.includes("--workflow")) {
    const text = workflowText(await bridge.getProjectWorkflow(project, request));
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });
  }
  return skillText(await bridge.getSkill(project, { ...request, name: option("--skill") }), true);
}

if (require.main === module) {
  // Shorter than the registered hook's 30s. Nothing is emitted before full validation.
  const timer = setTimeout(() => { process.stderr.write("EditorLM guidance timed out; load it explicitly with the EditorLM MCP tools.\n"); process.exit(1); }, 25_000);
  void loadClaudeGuidance(process.argv.slice(2)).then(text => {
    clearTimeout(timer); process.stdout.write(text, () => process.exit(0));
  }).catch(() => {
    clearTimeout(timer);
    // Never print bridge descriptors, credentials, partial bodies or raw transport errors.
    process.stderr.write("EditorLM guidance was not loaded. Use get_project_workflow or get_skill; report any access error accurately.\n");
    process.exit(1);
  });
}
