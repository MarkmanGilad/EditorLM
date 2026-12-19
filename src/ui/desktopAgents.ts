import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { desktopSession } from "../gateway/desktopSession.js";
import type { AgentInstallation } from "./agentInstallation.js";

const providers = [
  { name: "Codex", id: "openai.chatgpt" },
  { name: "Claude Code", id: "anthropic.claude-code" },
  ...(process.env.EDITORLM_DESKTOP_COPILOT_VERSION ? [{ name: "Copilot", id: "github.copilot-chat" }] : [])
];
let current = providers.map(({name}): AgentInstallation => ({name, phase: "queued"}));
export const desktopAgentInstallation = (): AgentInstallation[] => current;
export const desktopAgentExtension = (name: string) => providers.find(provider => provider.name === name)?.id;
type Report = (rows: AgentInstallation[]) => void;
let running: Promise<void> | undefined;

// All downloads and installation happen in the account launcher before the workbench starts.
export function prepareDesktopAgents(report: Report = () => {}, options?: {trustGranted: boolean}): Promise<void> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return Promise.resolve();
  running ??= activateProviders(report, options?.trustGranted === true).finally(() => { running = undefined; });
  return running;
}

// Granting trust can reach the extension host just before the enabled
// extensions are registered. Wait only for a missing required provider.
// Never change enablement, accept a different version or delay a ready one.
function afterTrust(id: string): Promise<vscode.Extension<unknown> | undefined> {
  return new Promise(resolve => {
    const finish = (provider: vscode.Extension<unknown> | undefined) => {
      clearTimeout(timeout);
      listener.dispose();
      resolve(provider);
    };
    const check = () => {
      const provider = vscode.extensions.getExtension(id);
      if (provider) finish(provider);
    };
    const listener = vscode.extensions.onDidChange(check);
    const timeout = setTimeout(() => finish(vscode.extensions.getExtension(id)), 4000);
    check(); // Cover a registration between the initial lookup and subscription.
  });
}

async function activateProviders(report: Report, trustGranted: boolean): Promise<void> {
  current = providers.map(({name}) => ({name, phase:"queued"}));
  try {
    const catalog = JSON.parse(await readFile(process.env.EDITORLM_AGENT_CATALOG!, "utf8")) as {id:string; version:string}[];
    const settings = vscode.workspace.getConfiguration("extensions");
    // The current editor uses "on"/"off". Rewriting "off" as false makes it
    // normalize the same setting again on the next start.
    const autoUpdate = settings.get("autoUpdate");
    if (autoUpdate !== "off" && autoUpdate !== false) {
      await settings.update("autoUpdate", typeof autoUpdate === "string" ? "off" : false, vscode.ConfigurationTarget.Global);
    }
    // Providers have independent activation events. Start all of them before
    // waiting for the slowest one, preserving the catalog order in the UI.
    await Promise.all(providers.map(async provider => {
      let extension = vscode.extensions.getExtension(provider.id);
      const version = provider.id === "github.copilot-chat" ? process.env.EDITORLM_DESKTOP_COPILOT_VERSION : catalog.find(row => row.id === provider.id)?.version;
      if (!extension && version && trustGranted && provider.id !== "github.copilot-chat") {
        extension = await afterTrust(provider.id);
      }
      let active = false;
      if (extension && version && extension.packageJSON.version === version && (!trustGranted || vscode.workspace.isTrusted)) {
        try { await extension.activate(); active = extension.isActive; } catch { /* Report a stable error code. */ }
      } else if (!extension && provider.id === "github.copilot-chat" && version) {
        // A signed-out profile can use the native Copilot onboarding even when
        // the bundled provider is globally disabled. The query changes no settings.
        const bundled = await vscode.commands.executeCommand<string>("_editorlm.copilotAvailableForSignIn").then(value => value, () => undefined);
        active = bundled === version;
      }
      current = current.map(row => row.name !== provider.name ? row : active
        ? {name: provider.name, phase:"ready"} : {name:provider.name, phase:"failed", reason:"registration"});
      report(current);
    }));
  } catch {
    current = providers.map(({name}) => ({name, phase:"failed", reason:"setup"}));
    report(current);
  }
  if (current.some(row => row.phase === "failed")) await desktopSession("agent-failed").catch(() => undefined);
}
