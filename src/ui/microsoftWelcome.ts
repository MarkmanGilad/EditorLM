import * as vscode from "vscode";

export async function suppressMicrosoftWelcome(): Promise<void> {
  if (!shouldSuppressMicrosoftWelcome()) {
    return;
  }
  const workbench = vscode.workspace.getConfiguration("workbench");
  if (workbench.get<string>("startupEditor") === "none") {
    return;
  }
  try {
    await workbench.update("startupEditor", "none", vscode.ConfigurationTarget.Global);
  } catch {
    // A locked or policy-managed user setting must not prevent EditorLM from starting.
  }
}

function shouldSuppressMicrosoftWelcome(): boolean {
  return vscode.workspace.getConfiguration("editorlm").get<boolean>("suppressMicrosoftWelcome", true);
}

export async function closeMicrosoftWelcomeTabs(): Promise<void> {
  if (!shouldSuppressMicrosoftWelcome()) {
    return;
  }
  const welcomeTabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(isMicrosoftWelcomeTab);
  if (welcomeTabs.length > 0) {
    await vscode.window.tabGroups.close(welcomeTabs, true);
  }
}

export function isMicrosoftWelcomeTab(tab: vscode.Tab): boolean {
  if (!tab.isDirty && tab.label === "Welcome") return true;
  if (tab.input instanceof vscode.TabInputText) {
    return tab.input.uri.scheme.toLowerCase() === "walkthrough"
      && tab.input.uri.authority === "vscode_getting_started";
  }
  if (tab.input instanceof vscode.TabInputCustom) {
    return tab.input.viewType === "workbench.editors.gettingStartedInput";
  }
  return tab.input instanceof vscode.TabInputWebview
    && tab.input.viewType === "workbench.editors.gettingStartedInput";
}
