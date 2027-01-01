import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { codexAgentHost, desktopAgentSelected } from "../core/agentHosts.js";
import { editorLmApplicationDataRoot, missingHostConsent } from "../core/usageConsent.js";
import { ownedCodexSection, refreshOwnedCodexRuntime } from "./codexMcpOwnership.js";
import { installMcpRuntime } from "./mcpRuntime.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";

/** Called before the workbench may spawn Codex. Only the private desktop
 * profile participates. First setup still belongs to the trusted project. */
export async function prepareDesktopMcp({extensionPath, userData, runtime, consentPath, applicationData}: {
  extensionPath:string; userData:string; runtime:string; consentPath?:string; applicationData?:string;
}): Promise<boolean> {
  if (!desktopAgentSelected(codexAgentHost)) return false;
  const config = join(userData, "agents", codexAgentHost, "config.toml");
  const receipt = await lstat(config + ".editorlm-receipt.json").catch(() => undefined);
  if (!receipt?.isFile() || !(await lstat(config)).isFile() || (await missingHostConsent([codexAgentHost], consentPath)).length) return false;
  const version = JSON.parse(await readFile(join(extensionPath, "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false;
  // Electron returns e.g. D:\Users while VS Code's globalStorageUri.fsPath
  // uses d:\Users. Use the exact spelling the extension will register so
  // startup cannot rewrite the same command twice and ask for a reload.
  const storage = join(userData, "User", "globalStorage", "editorlm.editorlm");
  const fsPath = process.platform === "win32" ? storage.replace(/^[A-Z](?=:\\)/, drive => drive.toLowerCase()) : storage;
  const section = ownedCodexSection(await readFile(config, "utf8"));
  if (!section || section.includes(JSON.stringify(join(fsPath, "mcp-runtimes", version, "mcp", "server.js")))) return false;
  const command = join(runtime, "node", process.platform === "win32" ? "node.exe" : "node");
  const registry = join(applicationData ?? editorLmApplicationDataRoot(), "EditorLM", "mcp-bridges");
  if (!section.includes(JSON.stringify(command)) || !section.includes(JSON.stringify(registry))) return false;
  if (await findSqliteCapableNodeRuntime({includeCodexRuntime:false}) !== command) return false;
  const installed = await installMcpRuntime({extensionPath, globalStorageUri:{fsPath}, extension:{packageJSON:{version}}});
  return refreshOwnedCodexRuntime(config, command, installed.serverPath, registry);
}
