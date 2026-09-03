import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { atomicWrite } from "../shared/atomicWrite.js";

import { hasUsageConsent } from "../core/usageConsent.js";
import { addEditorLmMcpSection, hasCompleteEditorLmMcpRegistration, hasEditorLmMcpSection, removeEditorLmMcpSection } from "./codexMcpConfig.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";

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
  // Reconcile on every activation so upgrades can replace an older bridge path.
  const changed = await registerEditorLmMcp(context, registryPath);
  await context.globalState.update(installationRegistrationAppliedKey, true);
  return { applied: true, changed };
}

export async function enableEditorLmMcp(context: vscode.ExtensionContext, registryPath: string): Promise<EditorLmMcpRegistrationResult> {
  if (!await hasUsageConsent()) {
    void vscode.window.showWarningMessage("Accept the EditorLM installation conditions before enabling its Codex tools.");
    return { applied: false, changed: false };
  }
  const changed = await registerEditorLmMcp(context, registryPath);
  await context.globalState.update(installationRegistrationAppliedKey, true);
  void vscode.window.showInformationMessage("EditorLM tools were registered.");
  return { applied: true, changed };
}

async function registerEditorLmMcp(context: vscode.ExtensionContext, registryPath: string): Promise<boolean> {
  const runtimeServer = await installRuntime(context);
  const nodeCommand = await findSqliteCapableNodeRuntime();
  const configPath = codexConfigPath();
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const current = await fs.readFile(configPath, "utf8").catch(() => "");
  const updated = addEditorLmMcpSection(current, nodeCommand, runtimeServer, registryPath);
  const changed = updated !== current;
  if (changed) await atomicWrite(configPath, updated);
  const verified = await fs.readFile(configPath, "utf8");
  if (!hasCompleteEditorLmMcpRegistration(verified, nodeCommand, runtimeServer, registryPath)) {
    throw new Error("EditorLM could not verify its Codex tool registration.");
  }
  return changed;
}

export async function disableEditorLmMcp(): Promise<void> {
  const configPath = codexConfigPath();
  const current = await fs.readFile(configPath, "utf8").catch(() => "");
  if (!hasEditorLmMcpSection(current)) {
    void vscode.window.showInformationMessage("EditorLM tools are not registered in Codex.");
    return;
  }
  await atomicWrite(configPath, removeEditorLmMcpSection(current));
  void vscode.window.showInformationMessage("EditorLM tools were removed from Codex. Restart Codex to unload them.");
}

export async function refreshRegisteredMcpRuntime(context: vscode.ExtensionContext): Promise<void> {
  if (await isEditorLmMcpRegistered()) await installRuntime(context);
}

async function installRuntime(context: vscode.ExtensionContext): Promise<string> {
  const runtimeRoot = path.join(context.globalStorageUri.fsPath, "mcp-runtime");
  await fs.mkdir(runtimeRoot, { recursive: true });
  for (const folder of ["mcp", "embedding", "gateway", "shared", "core", "impairmentSchedule", "tools"]) {
    const destination = path.join(runtimeRoot, folder);
    await fs.rm(destination, { recursive: true, force: true });
    await fs.cp(path.join(context.extensionPath, "out", "src", folder), destination, { recursive: true, force: true });
  }
  return path.join(runtimeRoot, "mcp", "server.js");
}

function codexConfigPath(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "config.toml");
}
