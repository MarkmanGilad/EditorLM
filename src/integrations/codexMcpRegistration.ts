import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { addEditorLmMcpSection, hasEditorLmMcpSection, removeEditorLmMcpSection } from "./codexMcpConfig.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";

export async function isEditorLmMcpRegistered(): Promise<boolean> {
  try { return hasEditorLmMcpSection(await fs.readFile(codexConfigPath(), "utf8")); } catch { return false; }
}

export async function enableEditorLmMcp(context: vscode.ExtensionContext, descriptorPath: string): Promise<void> {
  const confirmation = await vscode.window.showWarningMessage(
    "Enable EditorLM tools in Codex? This adds one removable local MCP server entry to your personal Codex configuration. It stores no EditorLM account token or provider key.",
    { modal: true },
    "Enable EditorLM Tools",
  );
  if (confirmation !== "Enable EditorLM Tools") return;
  const runtimeServer = await installRuntime(context);
  const nodeCommand = await findSqliteCapableNodeRuntime();
  const configPath = codexConfigPath();
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const current = await fs.readFile(configPath, "utf8").catch(() => "");
  const updated = addEditorLmMcpSection(current, nodeCommand, runtimeServer, descriptorPath);
  await atomicWrite(configPath, updated);
  void vscode.window.showInformationMessage("EditorLM tools were registered. Restart Codex or open a new Codex task to load them.");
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
  for (const folder of ["mcp", "embedding", "gateway"]) {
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
