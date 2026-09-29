import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";

export interface ClaudeMcpRegistration {
  type: "stdio";
  command: string;
  args: string[];
}

export function claudeMcpRegistration(command: string, server: string, registry: string, project: string): ClaudeMcpRegistration {
  for (const value of [command, server, registry, project]) {
    if ((!posix.isAbsolute(value) && !win32.isAbsolute(value)) || /[\u0000-\u001f$]/u.test(value)) {
      throw new Error("claude_mcp_path_invalid");
    }
  }
  return { type: "stdio", command, args: [server, "--bridge-registry", registry, "--agent-host", "claude-code", "--project-root", project] };
}

function parse(content: string): Record<string, unknown> {
  const value: unknown = JSON.parse(content);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("claude_mcp_config_invalid");
  const config = value as Record<string, unknown>;
  if (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers))) {
    throw new Error("claude_mcp_config_invalid");
  }
  return config;
}

/** Presence is not ownership; validate the file before treating cleanup as a no-op. */
export function hasClaudeMcpRegistration(content: string | undefined): boolean {
  if (content === undefined) return false;
  return Object.hasOwn((parse(content).mcpServers as Record<string, unknown> | undefined) ?? {}, "editorlm");
}

/** Ownership is an external EditorLM receipt, never inferred from the server name. */
export function updateClaudeMcpConfig(content: string | undefined, registration: ClaudeMcpRegistration, previousOwnedHash?: string): { content: string; ownedHash: string } {
  const config = content === undefined ? {} : parse(content);
  const servers = { ...(config.mcpServers as Record<string, unknown> | undefined) };
  if (Object.hasOwn(servers, "editorlm") && registrationHash(servers.editorlm) !== (previousOwnedHash ?? registrationHash(registration))) {
    throw new Error("claude_mcp_registration_collision");
  }
  servers.editorlm = registration;
  return { content: JSON.stringify({ ...config, mcpServers: servers }, null, 2) + "\n", ownedHash: registrationHash(registration) };
}

export function removeClaudeMcpConfig(content: string, ownedHash: string): string {
  const config = parse(content);
  const servers = { ...(config.mcpServers as Record<string, unknown> | undefined) };
  if (!Object.hasOwn(servers, "editorlm")) return content;
  if (registrationHash(servers.editorlm) !== ownedHash) throw new Error("claude_mcp_registration_collision");
  delete servers.editorlm;
  return JSON.stringify({ ...config, mcpServers: servers }, null, 2) + "\n";
}

function registrationHash(value: unknown): string {
  function canonical(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, canonical(value)]));
    return item;
  }
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
