import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { hasUsageConsent, missingHostConsent } from "../core/usageConsent.js";
import { hasCompleteEditorLmMcpRegistration, hasEditorLmMcpSection, legacyEditorLmBridgeRegistryPaths } from "./codexMcpConfig.js";
import { updateOwnedCodexRegistration } from "./codexMcpOwnership.js";
import { trackRegistration, removeTrackedRegistration } from "./registrationInventory.js";
import { readProjectCapabilities } from "../capabilities/projectState.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";
import { installMcpRuntime as installRuntime } from "./mcpRuntime.js";

const installationRegistrationAppliedKey = "editorlm.mcpInstallationRegistrationApplied.v2";

export interface EditorLmMcpRegistrationResult {
  applied: boolean;
  changed: boolean;
}

export async function isEditorLmMcpRegistered(): Promise<boolean> {
  try { return hasEditorLmMcpSection(await fs.readFile(codexConfigPath(), "utf8")); } catch { return false; }
}

export async function applyInstallationMcpRegistration(context: vscode.ExtensionContext, registryPath: string): Promise<EditorLmMcpRegistrationResult> {
  if (!await hasUsageConsent()) return { applied: false, changed: false };
  if ((await missingHostConsent(["codex"])).length) return { applied: false, changed: false };
  if (!(await readProjectCapabilities(selectedProject())).enabled["provider.codex"]) return { applied: false, changed: false };
  // Reconcile on every activation so upgrades can replace an older bridge path.
  const changed = await registerEditorLmMcp(context, registryPath);
  await context.globalState.update(installationRegistrationAppliedKey, true);
  return { applied: true, changed };
}

export async function enableEditorLmMcp(context: vscode.ExtensionContext, registryPath: string): Promise<EditorLmMcpRegistrationResult> {
  if (!await hasUsageConsent() || (await missingHostConsent(["codex"])).length) {
    void vscode.window.showWarningMessage("Accept the EditorLM installation conditions before enabling its Codex tools.");
    return { applied: false, changed: false };
  }
  const changed = await registerEditorLmMcp(context, registryPath);
  await context.globalState.update(installationRegistrationAppliedKey, true);
  return { applied: true, changed };
}

async function registerEditorLmMcp(context: vscode.ExtensionContext, registryPath: string): Promise<boolean> {
  const runtime = await installRuntime(context);
  const runtimeServer = runtime.serverPath;
  const nodeCommand = await findSqliteCapableNodeRuntime();
  const configPath = codexConfigPath();
  const project = selectedProject();
  const state = await readProjectCapabilities(project);
  if (!state.hosts.includes("codex")) throw new Error("capability_provider_not_enabled");
  const owner = JSON.stringify([context.globalStorageUri.fsPath, project]);
  const changed = await trackRegistration({ host: "codex", owner, extensionPath: context.extensionPath, project, configPath }, () => updateOwnedCodexRegistration(configPath, owner, {
    command: nodeCommand, serverPath: runtimeServer, registryPath, medical: Boolean(state.enabled["medical.il-disability"]),
    legacyRegistryPaths: legacyEditorLmBridgeRegistryPaths(context.globalStorageUri.fsPath),
  }));
  const verified = await fs.readFile(configPath, "utf8");
  if (!hasCompleteEditorLmMcpRegistration(verified, nodeCommand, runtimeServer, registryPath, verified.includes("[mcp_servers.editorlm.tools.search_impairment_schedule]"))) {
    throw new Error("EditorLM could not verify its Codex tool registration.");
  }
  return changed || runtime.changed;
}

export async function disableEditorLmMcp(context: vscode.ExtensionContext): Promise<void> {
  await removeTrackedRegistration("codex", JSON.stringify([context.globalStorageUri.fsPath, selectedProject()]));
}

function selectedProject(): string {
  const roots = vscode.workspace.workspaceFolders;
  if (roots?.length !== 1 || roots[0].uri.scheme !== "file") throw new Error("Open one local EditorLM project.");
  return roots[0].uri.fsPath;
}

export async function refreshRegisteredMcpRuntime(context: vscode.ExtensionContext): Promise<boolean> {
  if (!await isEditorLmMcpRegistered()) return false;
  return (await installRuntime(context)).changed;
}

function codexConfigPath(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "config.toml");
}
