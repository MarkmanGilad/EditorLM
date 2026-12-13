import * as vscode from "vscode";

export async function suppressMicrosoftWelcome(): Promise<void> {
  if (!shouldSuppressMicrosoftWelcome()) {
    return;
  }
  // This targets a global preference. Existing choices such as a readme,
  // terminal or empty document do not open the native welcome page.
  const workbench = vscode.workspace.getConfiguration("workbench", null);
  const startup = workbench.get<string>("startupEditor");
  if (startup !== "welcomePage" && startup !== "welcomePageInEmptyWorkbench") return;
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
  if (tab.isDirty) return false;
  // Some workbench versions do not expose an input for their built-in page.
  // A real file or another extension's panel can also be named "Welcome".
  if (tab.input == null) return tab.label === "Welcome";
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
