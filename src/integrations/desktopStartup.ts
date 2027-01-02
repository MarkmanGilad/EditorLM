import * as vscode from "vscode";
import { desktopSession } from "../gateway/desktopSession.js";
import { chooseDesktopFolder, ownsDesktopStarter, type DesktopFolders } from "../project/desktopFolders.js";
import { hasDesktopProjectShell } from "../project/setupFolder.js";
import { readProjectCapabilitiesOptional } from "../capabilities/projectState.js";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { acceptUsageConsent, hasUsageConsent, missingHostConsent } from "../core/usageConsent.js";
import { agentHosts, desktopStarterHosts, defaultAgentHost, copilotAgentHost } from "../core/agentHosts.js";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import { installDesktopStarter } from "./capabilityIntegration.js";
import { openAgentPanels } from "./agentPanels.js";
import { selectedProjectAgents, focusSelectedAgent } from "./agentNavigation.js";

export type DesktopStartStage = "preparing" | "trust" | "consent" | "failed" | "ready";
const exists = (file: string) => stat(file).then(s => s.isFile(), () => false);

function inTrustedFolder(root: string): boolean {
  const folders = vscode.workspace.workspaceFolders;
  return vscode.workspace.isTrusted && folders?.length === 1 && folders[0].uri.scheme === "file" && folders[0].uri.fsPath === root;
}

// A custom editor can display the document without an active text editor.
// Only the selected tab in each group is visible.
export function hasVisibleDesktopDocument(): boolean {
  if (!vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile) return false;
  const groups = vscode.window.tabGroups.all;
  if (!groups.some(group => group.activeTab)) return vscode.window.activeTextEditor?.document.uri.scheme === "file";
  return groups.some(group => {
    const input = group.activeTab?.input;
    return (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) && input.uri.scheme === "file";
  });
}

// A selected Markdown preview may have no activeTextEditor. Only its visible
// source in another group makes this a restored editing split, in either order.
export function hasRestoredMarkdownSplit(): boolean {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE || !vscode.workspace.isTrusted ||
      vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile) return false;
  const groups = vscode.window.tabGroups;
  const selected = groups.activeTabGroup?.activeTab?.input;
  const preview = (input: unknown): input is vscode.TabInputCustom =>
    input instanceof vscode.TabInputCustom && input.viewType === "vscode.markdown.preview.editor";
  if (!(selected instanceof vscode.TabInputText || preview(selected)) || selected.uri.scheme !== "file") return false;
  return groups.all.some(group => {
    const other = group.activeTab?.input;
    if (!((selected instanceof vscode.TabInputText && preview(other)) ||
          (preview(selected) && other instanceof vscode.TabInputText))) return false;
    return other.uri.scheme === "file" && other.uri.toString() === selected.uri.toString();
  });
}

export class DesktopStartup {
  stage: DesktopStartStage = "preparing";
  private active?: Promise<void>;
  // The first interaction (trust, consent or recovery) owns its own surface.
  // Only an uninterrupted launch can hand off the sidebar to automatic Home.
  private finishPresentation!: (ready: boolean) => void;
  private presentation?: Promise<boolean> = new Promise(resolve => { this.finishPresentation = resolve; });
  get pendingPresentation() { return this.presentation; }
  cancelPendingReview(): void { this.finishPresentation(false); }
  private firstChatFolder?: string;
  constructor(private context: vscode.ExtensionContext, private account: EditorLmAccountService,
    private owner: string, private registry: () => Promise<string>, private update: () => void,
    private ownsSetupTab: () => boolean = () => false) {}
  private get key() { return "editorlm.desktop.folders." + this.owner; }
  private saved() { return this.context.globalState.get<DesktopFolders>(this.key) ?? {}; }
  private setStage(stage: DesktopStartStage) {
    this.stage = stage;
    this.update();
    const sent = desktopSession(`workspace-${stage}`);
    if (stage === "ready") {
      // Do not block setup or /workspace-ready on the view that follows it.
      void sent.then(() => {
        this.finishPresentation(true);
        this.presentation = undefined;
      }, () => this.cancelPendingReview());
    } else {
      if (stage !== "preparing") this.cancelPendingReview();
      void sent.catch(() => {});
    }
  }

  async selectFolder(): Promise<boolean> {
    const occupied = () => vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile ||
      vscode.window.activeTextEditor || hasRestoredMarkdownSplit();
    if (occupied()) return false;
    const selection = await chooseDesktopFolder(process.env.EDITORLM_DESKTOP_DOCUMENTS!, this.saved());
    const {open, ...saved} = selection;
    // A verified return reuses the same saved choice. A new or incomplete
    // starter still needs its folder and the normal trust and consent steps.
    if (process.env.EDITORLM_DESKTOP_SESSION_FILE && saved.last === open && saved.starterComplete === true) {
      if (hasVisibleDesktopDocument() && await hasUsageConsent()) {
        const [shell, state] = await Promise.all([
          hasDesktopProjectShell(open).catch(() => false),
          readProjectCapabilitiesOptional(open).catch(() => undefined),
        ]);
        if (shell && state?.enabled["editorlm.core"] && !state.pendingReload && hasVisibleDesktopDocument()) return false;
      }
    } else {
      await this.context.globalState.update(this.key, saved);
    }
    // A split or a user-selected editor can arrive while the folder is being
    // chosen. Keep any new starter's ownership record, without replacing it.
    if (process.env.EDITORLM_DESKTOP_SESSION_FILE && occupied()) return false;
    await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(open), false);
    return true;
  }

  async ownsCurrent(): Promise<boolean> {
    const folders = vscode.workspace.workspaceFolders;
    const folder = folders?.length === 1 ? folders[0].uri : undefined;
    return folder?.scheme === "file" && await ownsDesktopStarter(folder.fsPath, this.saved());
  }

  // On a verified return, activate the same provider prepare() will focus. A
  // profile may have several providers installed but this project only one.
  // Never use a previous folder's preference for setup or an explicit file open.
  returningAgent(): Promise<string | undefined> | undefined {
    const env = process.env;
    const resume = env.EDITORLM_DESKTOP_RESUME_AGENT;
    if (!resume || resume !== env.EDITORLM_DESKTOP_FIRST_AGENT || !env.EDITORLM_DESKTOP_SESSION_FILE ||
        env.EDITORLM_DESKTOP_WAIT_CHAT !== "1" || env.EDITORLM_DESKTOP_OPENING_EVIDENCE ||
        env.EDITORLM_DESKTOP_BACKGROUND_AGENTS || !vscode.workspace.isTrusted) return;
    const folders = vscode.workspace.workspaceFolders;
    const uri = folders?.length === 1 ? folders[0].uri : undefined;
    const saved = this.saved();
    if (uri?.scheme !== "file" || saved.last !== uri.fsPath ||
        (saved.starter === uri.fsPath && !saved.starterComplete)) return;
    const root = uri.fsPath;
    return Promise.all([hasDesktopProjectShell(root), selectedProjectAgents()]).then(([initialized, hosts]) => {
      if (!initialized || !hosts.length || !inTrustedFolder(root)) return;
      const allowed = desktopStarterHosts();
      const preferred = hosts.find(host => agentHosts[host].extensionId.toLowerCase() === resume) ?? hosts[0];
      if (allowed.includes(preferred)) return agentHosts[preferred].extensionId.toLowerCase();
    }).catch(() => undefined); // Regular startup still handles incomplete projects and errors.
  }

  finish(): Promise<void> {
    if (this.stage === "ready") return Promise.resolve();
    this.active ??= this.prepare().catch((error: unknown) => {
      const code = error instanceof Error && /^[a-z][a-z_]{2,64}$/.test(error.message) ? error.message : "desktop_setup_failed";
      console.error("EditorLM desktop preparation:", code);
      this.setStage("failed");
    }).finally(() => { this.active = undefined; });
    return this.active;
  }

  private async waitForChat(opened: keyof typeof agentHosts): Promise<void> {
    // Codex and Claude render in an asynchronously resolved native webview.
    // Copilot's built-in panel is opened by its own awaited chat command.
    if (process.env.EDITORLM_DESKTOP_WAIT_CHAT === "1" && opened !== copilotAgentHost &&
        !process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE &&
        !await vscode.commands.executeCommand<boolean>("_editorlm.waitForAssistantView", opened))
      throw Error("desktop_agent_panel_unavailable");
  }

  private async prepare(): Promise<void> {
    const started = Date.now();
    const selected = process.env.EDITORLM_DESKTOP_FIRST_AGENT;
    const starters = desktopStarterHosts();
    const initial = starters.find(host => agentHosts[host].extensionId.toLowerCase() === selected) ??
      starters[0] ?? defaultAgentHost;
    const folders = vscode.workspace.workspaceFolders;
    const uri = folders?.length === 1 ? folders[0].uri : undefined;
    if (uri?.scheme !== "file") {
      await vscode.commands.executeCommand(agentHosts[initial].panelCommand);
      await this.waitForChat(initial);
      this.setStage("ready"); return;
    }
    const root = uri.fsPath;
    if (!vscode.workspace.isTrusted) { this.setStage("trust"); return; }
    const saved = this.saved();
    const own = await this.ownsCurrent();
    const newStarter = own && !saved.starterComplete;
    if (newStarter) {
      const approved = process.env.EDITORLM_DESKTOP_STARTER_OWNER === this.owner;
      if (approved && !await hasUsageConsent()) await acceptUsageConsent();
      if (!await hasUsageConsent() || (!approved && (await missingHostConsent([...desktopStarterHosts()])).length)) {
        this.setStage("consent"); return;
      }
      this.setStage("preparing");
      await installDesktopStarter(this.context, this.account, uri.fsPath, await this.registry(), this.owner, () => this.ownsCurrent());
      if (!await hasDesktopProjectShell(uri.fsPath)) throw Error("desktop_starter_incomplete");
    } else if (saved.last !== uri.fsPath && await exists(join(uri.fsPath, ".editorlm", "PROJECT_MAP.md"))) {
      await this.context.globalState.update(this.key, {...this.saved(), last: uri.fsPath});
    }
    const hosts = await selectedProjectAgents();
    if (!inTrustedFolder(root)) throw Error("desktop_project_changed");
    if (newStarter) {
      if (!desktopStarterHosts().every(host => hosts.includes(host))) throw Error("desktop_starter_hosts_missing");
      if (!await this.ownsCurrent() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath !== uri.fsPath)
        throw Error("desktop_starter_changed");
      // Retrying a temporarily unavailable chat must not reinstall a verified project.
      await this.context.globalState.update(this.key, {...this.saved(), starterComplete: true, last: uri.fsPath});
      this.firstChatFolder = uri.fsPath;
    }
    const firstChat = own && this.firstChatFolder === uri.fsPath;
    if (firstChat && !selected && hosts.includes(copilotAgentHost)) {
      await openAgentPanels(hosts, (command, ...args) => vscode.commands.executeCommand(command, ...args), vscode.extensions);
    }
    // Only report readiness after the selected native panel has opened.
    if (process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_FIRST_AGENT)
      void desktopSession("workspace-chat").catch(() => {});
    const preferred = hosts.includes(initial) ? initial : hosts[0];
    const opening = Date.now();
    if (preferred) {
      if (!await focusSelectedAgent(preferred)) throw Error("desktop_agent_panel_unavailable");
    } else {
      await vscode.commands.executeCommand(agentHosts[initial].panelCommand);
    }
    const panel = Date.now();
    await this.waitForChat(preferred ?? initial);
    if (process.env.EDITORLM_DESKTOP_RESUME_AGENT)
      console.info("EditorLM returning chat", preferred ?? initial, "project", opening - started,
        "ms, open", panel - opening, "ms, view", Date.now() - panel, "ms");
    if (!inTrustedFolder(root)) throw Error("desktop_project_changed");
    // Capture the owned waiting/consent tab before the ready callback disposes
    // it. Slow first runs show that tab while the native providers load.
    const showHelp = firstChat && preferred && !process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE &&
      !vscode.window.activeTextEditor && (!vscode.window.tabGroups.activeTabGroup.activeTab || this.ownsSetupTab()) &&
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath === uri.fsPath;
    this.setStage("ready");
    if (showHelp) {
      void Promise.resolve(vscode.commands.executeCommand("editorlm.gettingStarted", "first-desktop-chat"))
        .catch(() => { /* Help remains available from the EditorLM panel. */ });
    }
  }
}
