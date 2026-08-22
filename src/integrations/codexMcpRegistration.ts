import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { hasUsageConsent } from "../core/usageConsent.js";
import { addEditorLmMcpSection, hasEditorLmMcpSection, removeEditorLmMcpSection } from "./codexMcpConfig.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";

const installationRegistrationAppliedKey = "editorlm.mcpInstallationRegistrationApplied.v2";

export async function isEditorLmMcpRegistered(): Promise<boolean> {
  try { return hasEditorLmMcpSection(await fs.readFile(codexConfigPath(), "utf8")); } catch { return false; }
}

export async function applyInstallationMcpRegistration(context: vscode.ExtensionContext, descriptorPath: string): Promise<boolean> {
  if (!await hasUsageConsent()) return false;
  if (context.globalState.get<boolean>(installationRegistrationAppliedKey, false)) return isEditorLmMcpRegistered();
  await registerEditorLmMcp(context, descriptorPath);
  await context.globalState.update(installationRegistrationAppliedKey, true);
  return true;
}

export async function enableEditorLmMcp(context: vscode.ExtensionContext, descriptorPath: string): Promise<boolean> {
  if (!await hasUsageConsent()) {
    void vscode.window.showWarningMessage("Accept the EditorLM installation conditions before enabling its Codex tools.");
    return false;
  }
  await registerEditorLmMcp(context, descriptorPath);
  await context.globalState.update(installationRegistrationAppliedKey, true);
  void vscode.window.showInformationMessage("EditorLM tools were registered. Restart Codex or open a new Codex task to load them.");
  return true;
}

async function registerEditorLmMcp(context: vscode.ExtensionContext, descriptorPath: string): Promise<void> {
  const runtimeServer = await installRuntime(context);
  const nodeCommand = await findSqliteCapableNodeRuntime();
  const configPath = codexConfigPath();
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const current = await fs.readFile(configPath, "utf8").catch(() => "");
  const updated = addEditorLmMcpSection(current, nodeCommand, runtimeServer, descriptorPath);
  await atomicWrite(configPath, updated);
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
  for (const folder of ["mcp", "embedding", "gateway", "shared"]) {
    await fs.cp(path.join(context.extensionPath, "out", "src", folder), path.join(runtimeRoot, folder), { recursive: true, force: true });
  }
  return path.join(runtimeRoot, "mcp", "server.js");
}

function codexConfigPath(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "config.toml");
}

async function atomicWrite(target: string, content: string): Promise<void> {
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, target).catch(async () => {
    await fs.copyFile(temporary, target);
    await fs.unlink(temporary).catch(() => {});
  });
}
