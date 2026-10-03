import { agentHostIds, agentHosts, copilotAgentHost } from "../core/agentHosts.js";
import type { AgentHost } from "../capabilities/projectState.js";

/** Commands verified in the installed extensions (Codex 26.917, Claude Code) on 23 Sep 2026. */
export const agentPanelCommands: Record<AgentHost, string> = Object.fromEntries(agentHostIds.map(host => [host, agentHosts[host].panelCommand])) as Record<AgentHost, string>;

/**
 * Open each ready assistant's panel. The last one opened stays in front; the
 * others remain as tabs in the same side bar. A panel that cannot open is
 * skipped: it never changes the completed installation result.
 */
export async function openAgentPanels(hosts: readonly AgentHost[], execute: (command: string, ...args: unknown[]) => PromiseLike<unknown>): Promise<AgentHost[]> {
  const opened: AgentHost[] = [];
  for (const host of [...new Set(hosts)]) {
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
