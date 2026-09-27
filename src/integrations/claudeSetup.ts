import { agentHosts } from "../core/agentHosts.js";
export const claudeCodeExtensionId = agentHosts["claude-code"].extensionId;

export interface ClaudeSetupDependencies {
  trusted: boolean;
  initialized: boolean;
  consented: boolean;
  extensionInstalled: boolean;
  confirm(): Promise<boolean>;
  apply(): Promise<void>;
}

/** Shared entry gate for explicit commands and subsequent onboarding integration. */
export async function runClaudeSetup(dependencies: ClaudeSetupDependencies): Promise<"cancelled" | "awaiting-native-connection"> {
  if (!dependencies.trusted) throw new Error("Trust this workspace before enabling EditorLM tools.");
  if (!dependencies.initialized) throw new Error("Open an initialized EditorLM project first.");
  if (!dependencies.consented) throw new Error("Accept the EditorLM installation conditions before enabling tools.");
  if (!dependencies.extensionInstalled) throw new Error("Install the Claude Code extension in this VS Code profile first. Claude Desktop and a standalone CLI are not required.");
  if (!await dependencies.confirm()) return "cancelled";
  await dependencies.apply();
  return "awaiting-native-connection";
}
