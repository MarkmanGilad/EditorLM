/** Explicit user action: the native Copilot UI owns enablement, sign-in and policy checks. */
export async function openCopilotSetup(options: {
  project?: string;
  currentProject?: string;
  pending: boolean;
  commands: () => PromiseLike<string[]>;
  execute: (command: string, ...args: unknown[]) => PromiseLike<unknown>;
}): Promise<boolean> {
  if (!options.project || options.project !== options.currentProject) throw Error("capability_local_folder_required");
  if (!options.pending) throw Error("capability_not_ready");
  if ((await options.commands()).includes("workbench.action.chat.triggerSetup")) {
    return await options.execute("workbench.action.chat.triggerSetup") === true;
  }
  await options.execute("extension.open", "github.copilot-chat");
  return false;
}
