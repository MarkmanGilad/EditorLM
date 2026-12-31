/** Host identities and metadata shared by the extension and retained MCP runtime.
 * Keep this module data-only: no VS Code, capability-service or adapter imports. */
export const agentHosts = {
  codex: {
    providerId: "provider.codex", label: "Codex", commandSuffix: "Codex",
    extensionId: "openai.chatgpt", panelCommand: "chatgpt.openSidebar",
    inputFocusCommand: "chatgpt.openSidebar",
    extensionDependencies: ["openai.codex-audio"],
    skillsDir: ".agents/skills", routerFile: "AGENTS.md", routerKind: "codex",
    account: "ChatGPT", toolResult: "compact",
  },
  "claude-code": {
    providerId: "provider.claude-code", label: "Claude Code", commandSuffix: "Claude",
    extensionId: "anthropic.claude-code", panelCommand: "claude-vscode.sidebar.open",
    inputFocusCommand: "claude-vscode.focus",
    extensionDependencies: [],
    skillsDir: ".claude/skills", routerFile: "CLAUDE.md", routerKind: "claude",
    account: "Claude", toolResult: "full",
  },
  "github-copilot": {
    providerId: "provider.github-copilot", label: "GitHub Copilot", commandSuffix: "Copilot",
    extensionId: "GitHub.copilot-chat", panelCommand: "workbench.action.chat.open",
    inputFocusCommand: "workbench.action.chat.open",
    extensionDependencies: [],
    skillsDir: ".agents/skills", routerFile: "AGENTS.md", routerKind: "codex",
    account: "GitHub", toolResult: "full",
  },
} as const;
export type AgentHost = keyof typeof agentHosts;
export const agentHostIds: readonly AgentHost[] = Object.freeze(Object.keys(agentHosts) as AgentHost[]);
export function hostExtensionIds(host: AgentHost): readonly string[] {
  return [...agentHosts[host].extensionDependencies, agentHosts[host].extensionId];
}
/** Linux marketplaces can supply a different host version from desktop installers.
 * VS Code installs a new host's declared dependencies; subsequent checks use its
 * registered manifest rather than imposing a dependency from another version. */
export function hostExtensionIdsForPlatform(host: AgentHost, platform: string,
  manifest?: { extensionDependencies?: unknown }): readonly string[] {
  if (platform !== "linux") return hostExtensionIds(host);
  const dependencies = manifest?.extensionDependencies ?? [];
  if (!Array.isArray(dependencies) || dependencies.some(id => typeof id !== "string" || !/^[a-z0-9-]+\.[a-z0-9-]+$/i.test(id))) {
    throw new Error("invalid_host_extension_dependencies");
  }
  return [...new Set([...dependencies, agentHosts[host].extensionId])];
}
/** Existing Codex registrations deliberately omit --agent-host. */
export const defaultAgentHost: AgentHost = "codex";
export const codexAgentHost: AgentHost = "codex";
export const claudeAgentHost: AgentHost = "claude-code";
/** Preinstalled assistants covered by version 1 of the website starter consent. */
export const cloudStarterHosts: readonly AgentHost[] = ["codex", "claude-code"];
/** The desktop base advertises its bundled Copilot version to independently updated components. */
export function desktopStarterHosts(): readonly AgentHost[] {
  const supported = process.env.EDITORLM_DESKTOP_COPILOT_VERSION ? agentHostIds : cloudStarterHosts;
  const chosen = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE || chosen === undefined) return supported;
  const ids = chosen.split(",");
  const hosts = ids.map(id => supported.find(host => agentHosts[host].extensionId.toLowerCase() === id));
  if (!isAgentHostList(hosts, {allowEmpty:false, duplicates:"reject", maxLength:supported.length}))
    throw Error("invalid_desktop_assistant_selection");
  return hosts;
}
/** Saved project membership and installed files do not opt another desktop profile into a provider. */
export function desktopAgentSelected(host: AgentHost): boolean {
  return !process.env.EDITORLM_DESKTOP_SESSION_FILE || process.env.EDITORLM_DESKTOP_SELECTED_AGENTS === undefined
    || desktopStarterHosts().includes(host);
}
export function isAgentHost(value: unknown): value is AgentHost {
  return typeof value === "string" && Object.hasOwn(agentHosts, value);
}
export function parseAgentHost(value: unknown, error: string): AgentHost {
  if (!isAgentHost(value)) throw new Error(error);
  return value;
}
export function hostFromProviderId(id: unknown, error: string): AgentHost {
  const host = agentHostIds.find(host => agentHosts[host].providerId === id);
  if (host === undefined) throw new Error(error);
  return host;
}
export function isAgentHostList(value: unknown, options: {
  allowEmpty: boolean; duplicates: "reject" | "allow"; maxLength: number | null;
}): value is AgentHost[] {
  return Array.isArray(value) && (options.allowEmpty || value.length > 0)
    && (options.maxLength === null || value.length <= options.maxLength)
    && value.every(isAgentHost)
    && (options.duplicates === "allow" || new Set(value).size === value.length);
}
/** Compile-time exhaustiveness and a runtime guard before host-specific actions. */
export function unhandledAgentHost(host: never): never {
  throw new Error("invalid_agent_host");
}
/** Only --agent-host changes parsing; every other server option retains its parser. */
export function agentHostFromArguments(args: readonly string[]): AgentHost {
  const positions = args.flatMap((value, index) => value === "--agent-host" ? [index] : []);
  if (!positions.length) return defaultAgentHost;
  const value = args[positions[0] + 1];
  if (positions.length !== 1 || value === undefined || value.startsWith("--")) throw new Error("invalid_agent_host");
  return parseAgentHost(value, "invalid_agent_host");
}

/** One owner per physical asset destination; removing a host keeps shared assets. */
export function distinctAssetHosts(hosts: readonly AgentHost[], field: "skillsDir" | "routerFile"): AgentHost[] {
  const seen = new Set<string>();
  return hosts.filter(host => {
    const destination = agentHosts[host][field];
    if (seen.has(destination)) return false;
    seen.add(destination);
    return true;
  });
}

export const copilotAgentHost = "github-copilot" as const satisfies AgentHost;
export function hostAvailableOnPlatform(host: AgentHost, platform: string = process.platform): boolean {
  return host !== copilotAgentHost || ((!process.env.EDITORLM_DESKTOP_SESSION_FILE || Boolean(process.env.EDITORLM_DESKTOP_COPILOT_VERSION)) && ["win32", "darwin", "linux"].includes(platform));
}
export function initialProviderIds(_platform: string = process.platform): string[] {
  return process.env.EDITORLM_DESKTOP_SESSION_FILE ? desktopStarterHosts().map(host => agentHosts[host].providerId) : [];
}

/** Existing guide action identifiers route only to registered native host panels. */
export function guideAgentHost(action: unknown): AgentHost | undefined {
  if (action === "guide-codex") return "codex";
  if (action === "guide-claude") return "claude-code";
  if (action === "guide-copilot") return "github-copilot";
  return undefined;
}
