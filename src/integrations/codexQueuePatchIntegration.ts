import * as vscode from "vscode";
import { applyCodexQueuePatch } from "./codexQueuePatch.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";

export function registerCodexQueuePatch(context: vscode.ExtensionContext): void {
  let running: Promise<void> | undefined;
  let checkPending = false;
  const check = () => {
    if (!vscode.workspace.isTrusted) return;
    if (running) { checkPending = true; return; }
    const extension = vscode.extensions.getExtension("openai.chatgpt");
    if (!extension) return;
    running = applyCodexQueuePatch(extension.extensionPath, extension.packageJSON.version).then(result => {
      if (result !== "applied") return;
      const he = getInterfaceLocale() === "he";
      const action = he ? "רענן חלון" : "Reload Window";
      void vscode.window.showInformationMessage(he
        ? "EditorLM החיל תיקון זמני לתור ההודעות ב־Codex. רענן את החלון כשהריצה הנוכחית מסתיימת."
        : "EditorLM applied a temporary Codex message-queue fix. Reload this window when the current run finishes.", action
      ).then(choice => { if (choice === action) void vscode.commands.executeCommand("workbench.action.reloadWindow"); });
    }).catch(error => {
      // Host compatibility must never prevent EditorLM from activating.
      console.warn("EditorLM Codex queue workaround was not applied:", error instanceof Error ? error.message : "unknown_error");
    }).finally(() => {
      running = undefined;
      if (checkPending) { checkPending = false; check(); }
    });
  };
  context.subscriptions.push(vscode.extensions.onDidChange(check), vscode.workspace.onDidGrantWorkspaceTrust(check));
  check();
}
