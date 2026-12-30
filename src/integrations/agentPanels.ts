import { agentHostIds, agentHosts, claudeAgentHost, copilotAgentHost, defaultAgentHost } from "../core/agentHosts.js";
import type { AgentHost } from "../capabilities/projectState.js";

/** Commands verified in the installed extensions (Codex 26.917, Claude Code) on 23 Sep 2026. */
export const agentPanelCommands: Record<AgentHost, string> = Object.fromEntries(agentHostIds.map(host => [host, agentHosts[host].panelCommand])) as Record<AgentHost, string>;

/**
 * Open each ready assistant's panel. The last one opened stays in front; the
 * others remain as tabs in the same side bar. A panel that cannot open is
 * skipped: it never changes the completed installation result.
 */
export async function openAgentPanels(hosts: readonly AgentHost[], execute: (command: string, ...args: unknown[]) => PromiseLike<unknown>,
  automaticDesktop?: Pick<typeof import("vscode").extensions, "getExtension">): Promise<AgentHost[]> {
  const opened: AgentHost[] = [];
  // Claude contributes its own tab before its first session. Selecting it
  // programmatically also asks for separate folder trust, even if the user
  // is opening Codex. Let Claude ask when its tab is actually selected.
  const views = automaticDesktop?.getExtension(agentHosts[claudeAgentHost].extensionId)?.packageJSON?.contributes?.views;
  const nativeClaude = views?.["claude-sidebar-secondary"];
  const deferClaude = hosts.includes(defaultAgentHost) && Array.isArray(nativeClaude) &&
    nativeClaude.some(view => view?.id === "claudeVSCodeSidebarSecondary");
  const order = new Set(hosts);
  // Match the starter's foreground panel on a new desktop folder. Copilot's
  // toolbar can otherwise push both of the other tabs into the overflow menu.
  if (automaticDesktop && order.delete(defaultAgentHost)) order.add(defaultAgentHost);
  for (const host of order) {
    if (host === claudeAgentHost && deferClaude) continue;
    try { await execute(agentPanelCommands[host], ...(host === copilotAgentHost ? [{ mode: "agent" }] : [])); opened.push(host); }
    catch { /* The user can still open the panel from its icon. */ }
  }
  return opened;
}

/** Hide only Copilot's view, preserving the sidebar and every external agent.
 * removeView is idempotent; toggleVisibility would reveal an already hidden view.
 * Materialize the container first because VS Code's removeView operates only on
 * a visible view. Callers subsequently open their selected agents.
 */
export async function hideUnselectedCopilotChat(hosts: readonly AgentHost[], commands: readonly string[], execute: (command: string, ...args: unknown[]) => PromiseLike<unknown>): Promise<boolean> {
  if (!hosts.length || hosts.includes(copilotAgentHost)) return false;
  const remove = "workbench.panel.chat.view.copilot.removeView";
  if (!commands.includes(remove) || !commands.includes(agentPanelCommands[copilotAgentHost])) return false;
  try {
    // Never open a newly unselected built-in chat just to close it again.
    const chosen = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
    if (!chosen || chosen.split(",").includes(agentHosts[copilotAgentHost].extensionId.toLowerCase()))
      await execute(agentPanelCommands[copilotAgentHost]);
    await execute(remove);
    return true;
  } catch { return false; }
}

export const chatVisibilitySelectionKey = "editorlm.chatVisibilitySelection.v1";
/** Apply once per saved selection; startup must preserve the user's later layout. */
export async function syncCopilotChatVisibility(hosts: readonly AgentHost[], commands: readonly string[], execute: (command: string, ...args: unknown[]) => PromiseLike<unknown>, previous: string | undefined, record: (selection: string) => PromiseLike<void>): Promise<boolean> {
  if (!hosts.length) return false;
  const selection = JSON.stringify([...new Set(hosts)].sort());
  if (selection === previous) return false;
  if (hosts.includes(copilotAgentHost)) { await record(selection); return false; }
  const hidden = await hideUnselectedCopilotChat(hosts, commands, execute);
  if (hidden) await record(selection);
  return hidden;
}
