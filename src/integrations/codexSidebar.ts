import { agentHosts } from "../core/agentHosts.js";
export const codexExtensionId = agentHosts.codex.extensionId;

export interface CodexExtension {
  activate(): PromiseLike<unknown>;
}

export interface CodexHost {
  findExtension(): CodexExtension | undefined;
  installExtension(): Promise<void>;
  openSidebar(): Promise<void>;
}

export type CodexSidebarResult = "opened" | "installed-and-opened";

export async function ensureCodexSidebar(host: CodexHost): Promise<CodexSidebarResult> {
  let extension = host.findExtension();
  let installed = false;

  if (!extension) {
    await host.installExtension();
    installed = true;
    extension = host.findExtension();
  }

  if (!extension) {
    throw new Error("Codex was installed but is not available to activate yet.");
  }

  await extension.activate();
  await host.openSidebar();
  return installed ? "installed-and-opened" : "opened";
}
