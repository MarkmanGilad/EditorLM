import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { desktopAgentStatus, desktopSession, type DesktopAgentStatus } from "../gateway/desktopSession.js";
import type { AgentInstallation } from "./agentInstallation.js";

const selected = process.env.EDITORLM_DESKTOP_SESSION_FILE ? process.env.EDITORLM_DESKTOP_SELECTED_AGENTS?.split(",") : undefined;
const available = [
  { name: "Codex", id: "openai.chatgpt" },
  { name: "Claude Code", id: "anthropic.claude-code" },
  ...(process.env.EDITORLM_DESKTOP_COPILOT_VERSION ? [{ name: "Copilot", id: "github.copilot-chat" }] : [])
];
const providers = available.filter(provider => !selected || selected.includes(provider.id));
const first = providers.find(provider => provider.id === process.env.EDITORLM_DESKTOP_FIRST_AGENT);
const deferred = new Set(first ? process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS?.split(",").filter(Boolean) : []);
const packages = deferred.has("openai.codex-audio")
  ? [...providers, {name:"Codex Audio", id:"openai.codex-audio"}] : providers;
function initialRows(primary = first): AgentInstallation[] {
  return packages.map(({name,id}) => ({name, phase:"queued", ...(id === primary?.id && {primary:true})}));
}
let current = initialRows();
export const desktopAgentInstallation = (): AgentInstallation[] => current;
export const desktopAgentExtension = (name: string) => providers.find(provider => provider.name === name)?.id;
// Settings can add a signed-in profile's first copy of another provider.
// Publish it only after registration and the local tools have been verified.
let added: vscode.EventEmitter<void> | undefined;
export function onDesktopAgentAdded(refresh: () => void): vscode.Disposable {
  added ??= new vscode.EventEmitter<void>();
  return added.event(refresh);
}
export function desktopAgentVerified(extensionId: string): void {
  if (!selected) return;
  const id = extensionId.toLowerCase();
  const provider = available.find(item => item.id === id);
  if (!provider || !process.env.EDITORLM_DESKTOP_SELECTED_AGENTS?.split(",").includes(id) ||
      providers.some(item => item.id === id)) return;
  providers.push(provider);
  current = [...current, {name:provider.name, phase:"ready"}];
  added?.fire();
}
type Report = (rows: AgentInstallation[]) => void;
let running: Promise<void> | undefined;

// The signed-in launcher owns downloads. The workbench checks registration
// and opens the selected provider without activating unrelated sessions.
export function prepareDesktopAgents(report: Report = () => {}, options?: {trustGranted: boolean; returningAgent?: Promise<string | undefined>}): Promise<void> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return Promise.resolve();
  running ??= activateProviders(report, options?.trustGranted === true, options?.returningAgent).finally(() => { running = undefined; });
  return running;
}

// Granting trust can reach the extension host just before the enabled
// extensions are registered. Only wait for a missing provider. The optional
// Copilot registration must never delay the two required providers.
// Never change enablement, accept a different version or delay a ready one.
function afterTrust(id: string, waitMs = 4000): Promise<vscode.Extension<unknown> | undefined> {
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
    const timeout = setTimeout(() => finish(vscode.extensions.getExtension(id)), waitMs);
    check(); // Cover a registration between the initial lookup and subscription.
  });
}

async function bundledCopilotVersion(): Promise<string | undefined> {
  // A signed-out profile may have the built-in provider disabled globally.
  // The workbench checks the user's policy and enablement without changing either.
  try { return await vscode.commands.executeCommand<string>("_editorlm.copilotAvailableForSignIn"); }
  catch { return undefined; }
}

async function activateProviders(report: Report, trustGranted: boolean, returningAgent?: Promise<string | undefined>): Promise<void> {
  let primary = first;
  current = initialRows();
  try {
    const [raw, resume] = await Promise.all([readFile(process.env.EDITORLM_AGENT_CATALOG!, "utf8"), returningAgent]);
    const catalog = JSON.parse(raw) as {id:string; version:string}[];
    if (first && resume && !deferred.size) {
      primary = providers.find(provider => provider.id === resume) ?? first;
      current = initialRows(primary);
    }
    const settings = vscode.workspace.getConfiguration("extensions");
    // The current editor uses "on"/"off". Rewriting "off" as false makes it
    // normalize the same setting again on the next start.
    const autoUpdate = settings.get("autoUpdate");
    if (autoUpdate !== "off" && autoUpdate !== false) {
      await settings.update("autoUpdate", typeof autoUpdate === "string" ? "off" : false, vscode.ConfigurationTarget.Global);
    }
    // Older bases prepare all providers. On a staged base, leave secondary
    // activation to their native commands and activation events.
    await Promise.all(providers.map(async provider => {
      const started = Date.now();
      if (deferred.has(provider.id)) return;
      let extension = vscode.extensions.getExtension(provider.id);
      const version = provider.id === "github.copilot-chat" ? process.env.EDITORLM_DESKTOP_COPILOT_VERSION : catalog.find(row => row.id === provider.id)?.version;
      const copilot = provider.id === "github.copilot-chat";
      let bundled: string | undefined;
      if (!extension && version && copilot) bundled = await bundledCopilotVersion();
      // The extension host can receive trust before the bundled Copilot
      // registration or the signed-out state is visible to the workbench.
      if (!extension && version && trustGranted && bundled === undefined && vscode.workspace.isTrusted) {
        extension = await afterTrust(provider.id);
        if (!extension && copilot && vscode.workspace.isTrusted) bundled = await bundledCopilotVersion();
      }
      let active = false;
      if (version && ((!trustGranted && !returningAgent) || vscode.workspace.isTrusted)) {
        if (extension && extension.packageJSON.version === version) {
          if (primary && primary.id !== provider.id) active = true;
          else try { await extension.activate(); active = extension.isActive; } catch { /* Report a stable error code. */ }
        } else if (!extension && copilot) {
          active = bundled === version;
        }
      }
      if (first) console.info("EditorLM provider", provider.id, active ? extension?.isActive ? "active" : "registered" : "unavailable", Date.now()-started, "ms");
      current = current.map(row => row.name !== provider.name ? row : active
        ? {...row, phase:"ready"} : {...row, phase:"failed", reason:"registration"});
      report(current);
    }));
  } catch {
    current = initialRows(primary).map(row => ({...row, phase:"failed", reason:"setup"}));
    report(current);
  }
  if (current.some(row => row.phase === "failed")) await desktopSession("agent-failed").catch(() => undefined);
}

async function packageRow(item: DesktopAgentStatus, name: string, catalog: {id:string; version:string}[]): Promise<AgentInstallation> {
  switch (item.phase) {
    case "ready": {
      // A successful CLI exit alone does not prove that the running editor
      // picked up its new profile. Wait for the native registration event.
      const extension = vscode.extensions.getExtension(item.id) ?? await afterTrust(item.id, 20000);
      const expected = catalog.find(entry => entry.id === item.id)?.version;
      const valid = extension && (item.id === "openai.codex-audio" || (expected && extension.packageJSON.version === expected));
      return valid ? {name, phase:"ready"} : {name, phase:"failed", reason:"registration"};
    }
    case "failed": return {name, phase:"failed", reason:item.reason === "agent_store" ? "store" :
      item.reason === "agent_checksum" ? "checksum" : "setup"};
    case "retrying": return {name, phase:"connecting"};
    case "extracting": return {name,phase:"extracting", files:item.received, received:item.total, total:100};
    default: return {name,phase:item.phase,received:item.received,total:item.total};
  }
}

let monitoring: Promise<void> | undefined;
export function monitorDesktopAgents(report: Report, retry=false): Promise<void> {
  if (!deferred.size) return Promise.resolve();
  monitoring ??= watchPackages(report,retry).finally(() => { monitoring = undefined; });
  return monitoring;
}

async function watchPackages(report: Report, retry: boolean): Promise<void> {
  const pending = packages.filter(provider => deferred.has(provider.id));
  const wait = () => new Promise(resolve => setTimeout(resolve, 1000));
  try {
    const catalog = JSON.parse(await readFile(process.env.EDITORLM_AGENT_CATALOG!, "utf8")) as {id:string;version:string}[];
    let failures = 0, last = "";
    while (pending.length && vscode.workspace.isTrusted) {
      let items: DesktopAgentStatus[];
      try {
        items = await desktopAgentStatus(retry);
        failures = 0;
      } catch (error) {
        if (++failures === 3) throw error;
        await wait(); continue;
      } finally { retry = false; }
      const key = JSON.stringify(items);
      if (key !== last) {
        last = key;
        for (const provider of [...pending]) {
          const item = items.find(entry => entry.id === provider.id);
          if (!item) throw Error("missing_install_status");
          const row = await packageRow(item,provider.name,catalog);
          current = current.map(value => value.name === row.name ? row : value);
          if (row.phase === "ready" || row.phase === "failed") pending.splice(pending.indexOf(provider), 1);
        }
        report(current);
      }
      if (pending.length) await wait();
    }
  } catch {
    current = current.map(row => pending.some(provider => provider.name === row.name) ? {name:row.name,phase:"failed",reason:"setup"} : row);
    report(current);
  }
  if (current.some(row => row.phase === "failed")) await desktopSession("agent-failed").catch(() => undefined);
}
