import * as vscode from "vscode";

// Keep these allowlists in sync with scripts/sync-command-languages.cjs. Existing
// Office, PDF, source and tagging handlers already own their Hebrew command IDs.
const menuActions = [
  "creditPrices", "openTranscriptText", "saveTranscriptClip",
  "reprocessSource", "openPdfExternally", "openInWord", "openInExcel", "openInPowerPoint",
  "openReadOnlyInOffice", "newWordDocument", "newExcelWorkbook", "newPowerPointPresentation",
  "tags.show", "tags.open", "tags.text", "tags.passage", "tags.documents", "tags.quick",
  "tags.details", "tags.back", "tags.preview", "tags.undo", "tags.redo", "tags.toggle",
];
const paletteActions = [
  "desktopDiagnostics", "desktopUpdate", "showAgents", "manageCapabilities",
  "openWelcome", "gettingStarted", "myAccount", "signOut",
];

export function registerLanguageCommands(context: vscode.ExtensionContext): void {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return;
  function register(actions: string[], suffixes: string[]) {
    for (const action of actions) {
      const command = "editorlm." + action;
      for (const suffix of suffixes) {
        context.subscriptions.push(vscode.commands.registerCommand(command + suffix,
          (...args: unknown[]) => vscode.commands.executeCommand(command, ...args)));
      }
    }
  }
  register(menuActions, ["Fr", "Es", "Ar"]);
  register(paletteActions, ["Fr", "Es", "Ar", "He"]);
}
