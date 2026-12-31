import * as vscode from "vscode";
import { homedir } from "node:os";
import { cloudDocumentsRoot } from "../project/setupFolder.js";
import { agentHosts, agentHostIds, claudeAgentHost, desktopAgentSelected, isAgentHost, isAgentHostList, type AgentHost } from "../core/agentHosts.js";
import { readProjectCapabilitiesOptional } from "../capabilities/projectState.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";
import { desktopAgentStatus } from "../gateway/desktopSession.js";

function projectPath(): string | undefined {
  const roots = vscode.workspace.workspaceFolders;
  return roots?.length === 1 && roots[0].uri.scheme === "file" ? roots[0].uri.fsPath : undefined;
}

/** Cloud exposes every preinstalled assistant; opening one remains a user action. */
export async function selectedProjectAgents(): Promise<AgentHost[]> {
  if (cloudDocumentsRoot(process.platform, true, homedir())) return [...agentHostIds];
  const project = projectPath();
  if (!project) return [];
  const state = await readProjectCapabilitiesOptional(project);
  if (process.env.EDITORLM_DESKTOP_SESSION_FILE && (!state?.enabled["editorlm.core"] || state.pendingReload)) return [];
  return projectPath() === project ? state?.hosts.filter(desktopAgentSelected) ?? [] : [];
}

export async function focusSelectedAgent(host: unknown): Promise<boolean> {
  if (!isAgentHost(host) || !(await selectedProjectAgents()).includes(host)) return false;
  const metadata = agentHosts[host];
  if (process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS?.split(",").includes(metadata.extensionId) &&
      !vscode.extensions.getExtension(metadata.extensionId)) {
    const item = (await desktopAgentStatus().catch(() => [])).find(entry => entry.id === metadata.extensionId);
    if (item && item.phase !== "ready") {
      const he = getInterfaceLocale() === "he";
      const details = he ? "פרטי ההתקנה" : "Installation details";
      const message = item.phase === "failed"
        ? he ? "ההתקנה נעצרה. אפשר לנסות שוב במסך ההתקנה." : "Installation stopped. Retry from the installation screen."
        : he ? "הסוכן עדיין מותקן ברקע. בינתיים אפשר להמשיך לעבוד." : "This assistant is still installing. You can keep working.";
      void vscode.window.showInformationMessage(message, details).then(choice => {
        if (choice === details) void vscode.commands.executeCommand("editorlm.openWelcome");
      });
      return false;
    }
  }
  try {
    // These native commands reveal existing conversations and own sign-in/input focus.
    await vscode.commands.executeCommand(metadata.panelCommand);
    // The desktop sidebar command already opens Claude. Its generic focus
    // command can create a second editor tab while the trust prompt is open.
    const sidebarOnly = host === claudeAgentHost && Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE);
    if (!sidebarOnly && metadata.inputFocusCommand !== metadata.panelCommand)
      await vscode.commands.executeCommand(metadata.inputFocusCommand);
    return true;
  } catch {
    void vscode.window.showInformationMessage(getInterfaceLocale() === "he"
      ? "לא ניתן להציג את הסוכן. בדוק את ההגדרה שלו בהגדרות EditorLM."
      : "This assistant could not be shown. Check its setup in EditorLM Settings.");
    return false;
  }
}

export function registerAgentNavigation(context: vscode.ExtensionContext): void {
  const report = (error: unknown) => vscode.window.showErrorMessage(getInterfaceLocale() === "he"
    ? "לא ניתן לקרוא את בחירת הסוכנים בפרויקט. פתח את הגדרות EditorLM."
    : "The project's assistant selection could not be read. Open EditorLM Settings.");
  let revision = 0;
  const refresh = async () => {
    const current = ++revision;
    const hosts = await selectedProjectAgents().catch((): AgentHost[] => []);
    if (current !== revision) return;
    await Promise.all(agentHostIds.map(host => vscode.commands.executeCommand("setContext", `editorlm.agentSelected.${host}`, hosts.includes(host))));
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/.editorlm/state/capabilities.json");
  context.subscriptions.push(watcher, watcher.onDidCreate(() => void refresh()), watcher.onDidChange(() => void refresh()),
    watcher.onDidDelete(() => void refresh()), vscode.workspace.onDidChangeWorkspaceFolders(() => void refresh()));
  void refresh();
  for (const host of agentHostIds) context.subscriptions.push(vscode.commands.registerCommand(`editorlm.focus${agentHosts[host].commandSuffix}`, async () => {
    try { return await focusSelectedAgent(host); } catch (error) { void report(error); return false; }
  }));
  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.focusAgent", async (host: unknown) => {
      try { return await focusSelectedAgent(host); } catch (error) { void report(error); return false; }
    }),
    vscode.commands.registerCommand("editorlm.showAgents", async () => {
      try {
        const project = projectPath(), hosts = await selectedProjectAgents(), he = getInterfaceLocale() === "he";
        if (!hosts.length) {
          void vscode.window.showInformationMessage(he ? "בחר סוכנים בהגדרות EditorLM." : "Choose assistants in EditorLM Settings.");
          return;
        }
        const choice = await vscode.window.showQuickPick(hosts.map(host => ({ label: agentHosts[host].label, host })), {
          title: he ? "סוכנים" : "Agents", placeHolder: he ? "לאיזה סוכן לעבור?" : "Which assistant would you like to use?",
        });
        if (choice && projectPath() === project) await focusSelectedAgent(choice.host);
      } catch (error) { void report(error); }
    }),
    vscode.commands.registerCommand("editorlm.setupAgentsReady", async (ready?: unknown) => {
      try {
        const hosts = await selectedProjectAgents();
        if (ready !== undefined && !isAgentHostList(ready, { allowEmpty: true, duplicates: "reject", maxLength: agentHostIds.length })) return;
        if (hosts.length === 1 && (ready === undefined || (ready as AgentHost[]).includes(hosts[0])))
          await focusSelectedAgent(hosts[0]);
        else if (hosts.length > 1) await vscode.commands.executeCommand("editorlm.gettingStarted");
      } catch (error) { void report(error); }
    }),
  );
}
