import { agentHosts, codexAgentHost, desktopAgentSelected } from "../core/agentHosts.js";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { hasUsageConsent, missingHostConsent } from "../core/usageConsent.js";
import { hasCompleteEditorLmMcpRegistration, hasEditorLmMcpSection, legacyEditorLmBridgeRegistryPaths } from "./codexMcpConfig.js";
import { existingTagPolicy, updateOwnedCodexRegistration } from "./codexMcpOwnership.js";
import { trackRegistration, removeTrackedRegistration } from "./registrationInventory.js";
import { readProjectCapabilities } from "../capabilities/projectState.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";
import { installMcpRuntime as installRuntime } from "./mcpRuntime.js";
import { installationStep } from "../shared/installationDiagnostics.js";

const installationRegistrationAppliedKey = "editorlm.mcpInstallationRegistrationApplied.v2";

export interface EditorLmMcpRegistrationResult {
  applied: boolean;
  changed: boolean;
}

export async function isEditorLmMcpRegistered(): Promise<boolean> {
  try { return hasEditorLmMcpSection(await fs.readFile(codexConfigPath(), "utf8")); } catch { return false; }
}

const activating = new WeakMap<vscode.ExtensionContext, { project: string; registryPath: string; task: Promise<EditorLmMcpRegistrationResult> }>();

export async function applyInstallationMcpRegistration(context: vscode.ExtensionContext, registryPath: string): Promise<EditorLmMcpRegistrationResult> {
  if (!vscode.workspace.isTrusted || !desktopAgentSelected(codexAgentHost)) return { applied: false, changed: false };
  const project = selectedProject();
  const running = activating.get(context);
  if (running?.project === project && running.registryPath === registryPath) return running.task;
  const task = reconcileInstallation(context, registryPath, project);
  activating.set(context, { project, registryPath, task });
  try { return await task; }
  finally { if (activating.get(context)?.task === task) activating.delete(context); }
}

async function reconcileInstallation(context: vscode.ExtensionContext, registryPath: string, project: string) {
  if (!await hasUsageConsent()) return { applied: false, changed: false };
  if ((await missingHostConsent(["codex"])).length) return { applied: false, changed: false };
  if (!(await readProjectCapabilities(project)).enabled[agentHosts.codex.providerId]) return { applied: false, changed: false };
  // Reconcile on every activation so upgrades can replace an older bridge path.
  const changed = await registerEditorLmMcp(context, registryPath, project);
  if (context.globalState.get(installationRegistrationAppliedKey) !== true)
    await installationStep("codex.state", async () => context.globalState.update(installationRegistrationAppliedKey, true));
  return { applied: true, changed };
}

export async function enableEditorLmMcp(context: vscode.ExtensionContext, registryPath: string): Promise<EditorLmMcpRegistrationResult> {
  if (!vscode.workspace.isTrusted || !desktopAgentSelected(codexAgentHost)) return { applied: false, changed: false };
  if (!await hasUsageConsent() || (await missingHostConsent(["codex"])).length) {
    void vscode.window.showWarningMessage("Accept the EditorLM installation conditions before enabling its Codex tools.");
    return { applied: false, changed: false };
  }
  const changed = await registerEditorLmMcp(context, registryPath);
  await installationStep("codex.state", async () => context.globalState.update(installationRegistrationAppliedKey, true));
  return { applied: true, changed };
}

/** Only the explicit Enable Tools action offers to remember the two additional
 * approvals. A normal launch keeps the previous policy, including after rollback. */
export async function offerTagToolApproval(context: vscode.ExtensionContext, registryPath: string,
  confirm: () => Promise<boolean>): Promise<"unavailable" | "declined" | "updated"> {
  if (!vscode.workspace.isTrusted || !desktopAgentSelected(codexAgentHost) ||
      !await hasUsageConsent() || (await missingHostConsent([codexAgentHost])).length) return "unavailable";
  const project = selectedProject();
  if (!await isEditorLmMcpRegistered()) return "unavailable";
  const state = await readProjectCapabilities(project);
  if (!state.hosts.includes(codexAgentHost) || !state.enabled[agentHosts.codex.providerId]) return "unavailable";
  const owner = JSON.stringify([context.globalStorageUri.fsPath, project]);
  const config = codexConfigPath();
  const server = path.join(context.globalStorageUri.fsPath, "mcp-runtimes", context.extension.packageJSON.version, "mcp", "server.js");
  const token = await existingTagPolicy(config, await fs.readFile(config, "utf8"), await findSqliteCapableNodeRuntime(),
    server, registryPath, Boolean(state.enabled["medical.il-disability"]), owner);
  if (!token) return "unavailable";
  if (!await confirm()) return "declined";
  await registerEditorLmMcp(context, registryPath, project, token);
  return "updated";
}

async function registerEditorLmMcp(context: vscode.ExtensionContext, registryPath: string,
  expectedProject = selectedProject(), tagApproval?: string): Promise<boolean> {
  const runtime = await installationStep("codex.runtime", () => installRuntime(context));
  const runtimeServer = runtime.serverPath;
  const nodeCommand = await installationStep("codex.node", () => findSqliteCapableNodeRuntime());
  const configPath = codexConfigPath();
  const { project, state } = await installationStep("codex.project", async () => {
    const project = selectedProject();
    const state = await readProjectCapabilities(project);
    if (project !== expectedProject || !vscode.workspace.isTrusted || !desktopAgentSelected(codexAgentHost) ||
        (tagApproval && !state.enabled[agentHosts.codex.providerId]) || !await hasUsageConsent() ||
        (await missingHostConsent([codexAgentHost])).length) throw new Error("capability_provider_not_enabled");
    if (!state.hosts.includes("codex")) throw new Error("capability_provider_not_enabled");
    return { project, state };
  });
  const owner = JSON.stringify([context.globalStorageUri.fsPath, project]);
  const changed = await installationStep("codex.registration", () => trackRegistration({ host: "codex", owner, extensionPath: context.extensionPath, project, configPath }, () => updateOwnedCodexRegistration(configPath, owner, {
    command: nodeCommand, serverPath: runtimeServer, registryPath, medical: Boolean(state.enabled["medical.il-disability"]),
    legacyRegistryPaths: legacyEditorLmBridgeRegistryPaths(context.globalStorageUri.fsPath), tagApproval,
  })));
  await installationStep("codex.verification", async () => {
    const verified = await fs.readFile(configPath, "utf8");
    if (!hasCompleteEditorLmMcpRegistration(verified, nodeCommand, runtimeServer, registryPath, verified.includes("[mcp_servers.editorlm.tools.search_impairment_schedule]")) &&
        !await existingTagPolicy(configPath, verified, nodeCommand, runtimeServer, registryPath, Boolean(state.enabled["medical.il-disability"]), owner)) {
      throw new Error("codex_mcp_verification_failed");
    }
  });
  return changed || runtime.changed;
}

export async function disableEditorLmMcp(context: vscode.ExtensionContext): Promise<void> {
  await removeTrackedRegistration("codex", JSON.stringify([context.globalStorageUri.fsPath, selectedProject()]));
}

function selectedProject(): string {
  const roots = vscode.workspace.workspaceFolders;
  if (roots?.length !== 1 || roots[0].uri.scheme !== "file") throw new Error("capability_local_folder_required");
  return roots[0].uri.fsPath;
}

export async function refreshRegisteredMcpRuntime(context: vscode.ExtensionContext): Promise<boolean> {
  if (!desktopAgentSelected(codexAgentHost) || !await isEditorLmMcpRegistered()) return false;
  return (await installRuntime(context)).changed;
}

function codexConfigPath(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "config.toml");
}
