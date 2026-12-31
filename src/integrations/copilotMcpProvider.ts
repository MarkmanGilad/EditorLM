import { copilotAgentHost, desktopAgentSelected, hostAvailableOnPlatform } from "../core/agentHosts.js";
import * as vscode from "vscode";
import { resolve } from "node:path";
import { agentHosts } from "../core/agentHosts.js";
import { hasUsageConsent, missingHostConsent } from "../core/usageConsent.js";
import { readProjectCapabilitiesOptional } from "../capabilities/projectState.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";
import { installMcpRuntime } from "./mcpRuntime.js";
import { trackRegistration, removeTrackedRegistration } from "./registrationInventory.js";
import { configureCopilotImageTransport } from "./copilotImageSettings.js";

const host = copilotAgentHost;
export const copilotMcpProviderId = "editorlm.copilot";
const definitions = new Map<string, vscode.McpStdioServerDefinition>();
let changed: vscode.EventEmitter<void> | undefined;

async function allowed(project: string): Promise<boolean> {
  if (!desktopAgentSelected(host) || !hostAvailableOnPlatform(copilotAgentHost, process.platform) || !vscode.workspace.isTrusted || !await hasUsageConsent()
    || (await missingHostConsent([host])).length) return false;
  if (vscode.workspace.getConfiguration("chat").get<boolean>("disableAIFeatures", false)
    || !vscode.extensions.getExtension(agentHosts[host].extensionId)) return false;
  const roots = vscode.workspace.workspaceFolders;
  if (roots?.length !== 1 || roots[0].uri.scheme !== "file" || resolve(roots[0].uri.fsPath) !== resolve(project)) return false;
  const state = await readProjectCapabilitiesOptional(project);
  return Boolean(state?.hosts.includes(host) && state.enabled[agentHosts[host].providerId]);
}

/** Native provider: no workspace MCP config and no credentials in the definition. */
export function registerCopilotMcpProvider(context: vscode.ExtensionContext): void {
  if (changed || !desktopAgentSelected(host) || !hostAvailableOnPlatform(copilotAgentHost, process.platform) || typeof vscode.lm?.registerMcpServerDefinitionProvider !== "function") return;
  changed = new vscode.EventEmitter<void>();
  const emitter = changed;
  const watcher = vscode.workspace.createFileSystemWatcher("**/.editorlm/state/capabilities.json");
  context.subscriptions.push(watcher, watcher.onDidChange(() => emitter.fire()), watcher.onDidCreate(() => emitter.fire()), watcher.onDidDelete(() => emitter.fire()));
  context.subscriptions.push(emitter, vscode.lm.registerMcpServerDefinitionProvider(copilotMcpProviderId, {
    onDidChangeMcpServerDefinitions: emitter.event,
    provideMcpServerDefinitions: async () => {
      const result: vscode.McpStdioServerDefinition[] = [];
      for (const [project, definition] of definitions) if (await allowed(project)) result.push(definition);
      return result;
    },
    resolveMcpServerDefinition: async definition => {
      const project = definition instanceof vscode.McpStdioServerDefinition ? definition.cwd?.fsPath : undefined;
      const expected = project ? definitions.get(resolve(project)) : undefined;
      if (!project || !await allowed(project) || !expected
        || !(definition instanceof vscode.McpStdioServerDefinition)
        || definition.label !== expected.label || definition.command !== expected.command || definition.version !== expected.version
        || JSON.stringify(definition.args) !== JSON.stringify(expected.args)
        || Object.keys(definition.env).length !== 0) throw Error("capability_provider_not_enabled");
      return expected;
    },
  }), { dispose: () => { definitions.clear(); if (changed === emitter) changed = undefined; } });
}

export async function applyCopilotMcpRegistration(context: vscode.ExtensionContext, registry: string, project: string, approvedInstall = false): Promise<boolean> {
  if (!desktopAgentSelected(host) || !hostAvailableOnPlatform(copilotAgentHost, process.platform) || !vscode.workspace.isTrusted || !await hasUsageConsent()
    || (await missingHostConsent([host])).length) return false;
  const state = await readProjectCapabilitiesOptional(project);
  if (!state?.hosts.includes(host) || !approvedInstall && !state.enabled[agentHosts[host].providerId]) return false;
  // A user can opt in later from Settings in this same window.
  if (!changed && approvedInstall) registerCopilotMcpProvider(context);
  if (!changed) throw Error("copilot_mcp_provider_unavailable");
  const command = await findSqliteCapableNodeRuntime({ includeCodexRuntime: false });
  const runtime = await installMcpRuntime(context);
  await configureCopilotImageTransport(project, true);
  const definition = new vscode.McpStdioServerDefinition("EditorLM", command,
    [runtime.serverPath, "--bridge-registry", registry, "--agent-host", host, "--project-root", project], {},
    String(context.extension.packageJSON.version));
  definition.cwd = vscode.Uri.file(project);
  await trackRegistration({ host, owner: JSON.stringify([context.globalStorageUri.fsPath, project]),
    extensionPath: context.extensionPath, project, configPath: runtime.serverPath }, async () => {
      definitions.set(resolve(project), definition);
      changed?.fire();
    });
  return runtime.changed;
}

export async function disableCopilotMcp(context: vscode.ExtensionContext, project: string): Promise<void> {
  definitions.delete(resolve(project));
  changed?.fire();
  await configureCopilotImageTransport(project, false);
  await removeTrackedRegistration(host, JSON.stringify([context.globalStorageUri.fsPath, project]));
}

export async function verifyCopilotDefinition(project: string, command: string, server: string, registry: string): Promise<boolean> {
  const definition = definitions.get(resolve(project));
  return await allowed(project) && Boolean(definition && definition.command === command
    && definition.cwd?.fsPath === project && JSON.stringify(definition.args) === JSON.stringify(
      [server, "--bridge-registry", registry, "--agent-host", host, "--project-root", project]));
}
