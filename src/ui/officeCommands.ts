import * as vscode from "vscode";
import { openLocalOffice } from "../integrations/localOffice.js";
import { homedir } from "node:os";
import { OfficeClient, OfficeError, officeSnapshot } from "../gateway/officeClient.js";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import { cloudDocumentsRoot } from "../project/setupFolder.js";
import { getInterfaceLocale } from "./interfaceLocale.js";
import { officeText } from "./officeMessages.js";

export function registerOfficeCommands(context: vscode.ExtensionContext, account: EditorLmAccountService): void {
  const documents = cloudDocumentsRoot(process.platform, true, homedir());
  const desktop = Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE) && ["win32", "darwin"].includes(process.platform);
  const client = new OfficeClient(() => account.getActiveAccessToken());
  let busy = false;
  let disposed = false;
  let refreshVersion = 0;
  const refresh = async () => {
    const version = ++refreshVersion;
    let enabled = desktop;
    if (!desktop && documents) { try { await client.status(); enabled = true; } catch { /* Disabled by default, including unavailable service. */ } }
    if (!disposed && version === refreshVersion) await vscode.commands.executeCommand("setContext", "editorlm.officeEnabled", enabled);
  };
  context.subscriptions.push({ dispose: () => { disposed = true; } }, account.onDidChangeAccount(() => { void refresh(); }));
  void refresh();
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.editInOffice", async (selected?: vscode.Uri) => {
    const he = getInterfaceLocale() === "he";
    const text = (en: string, hebrew: string) => he ? hebrew : en;
    if (busy) {
      void vscode.window.showInformationMessage(desktop ? officeText(getInterfaceLocale(), "alreadyOpening")
        : text("An Office upload is already in progress.", "העלאה ל־Office כבר מתבצעת."));
      return;
    }
    busy = true;
    try {
      const file = selected ?? vscode.window.activeTextEditor?.document.uri;
      const root = file && vscode.workspace.getWorkspaceFolder(file)?.uri;
      if (!vscode.workspace.isTrusted || !file || !root || file.scheme !== "file" || root.scheme !== "file") {
        throw new OfficeError("office_work_file_required");
      }
      if (desktop) {
        await openLocalOffice(root.fsPath, file.fsPath);
        return;
      }
      if (!documents) throw new OfficeError("office_work_file_required");
      // Bind this entire operation to the EditorLM account that initiated it.
      const access = await account.getActiveAccessToken();
      const operationClient = new OfficeClient(async () => access);
      let connection = await operationClient.status();
      if (!connection.connected) {
        const url = await account.startBrowserLink("office", getInterfaceLocale());
        if (!await vscode.env.openExternal(vscode.Uri.parse(url))) throw new OfficeError("office_browser_not_opened");
        const connected = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
          title: text("Complete Microsoft sign-in in your browser…", "השלם את ההתחברות ל־Microsoft בדפדפן…"),
          cancellable: true }, async (_progress, cancellation) => {
          const deadline = Date.now() + 5 * 60_000;
          while (!disposed && !cancellation.isCancellationRequested && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            if (disposed || cancellation.isCancellationRequested) return false;
            connection = await operationClient.status();
            if (connection.connected) return true;
          }
          return false;
        });
        if (!connected) return;
      }
      // Validate/snapshot before offering any external copy. No read from protected trees.
      let snapshot = await officeSnapshot(root.fsPath, file.fsPath, documents);
      const existing = await operationClient.lookup(snapshot.source);
      const create = text("Copy to OneDrive and edit", "העתקה ל־OneDrive ועריכה");
      const reopen = text("Open existing OneDrive copy", "פתיחת העותק הקיים ב־OneDrive");
      const changed = existing && existing.revision !== snapshot.revision ? text("The project file has changed since the last copy. ", "הקובץ בפרויקט השתנה מאז ההעתקה האחרונה. ") : "";
      const choice = await vscode.window.showInformationMessage(connection.label + " — " + changed + text(
        "Office saves in your OneDrive. The project file stays unchanged. To return edits, download from Office and upload to work/. A new copy does not replace earlier copies.",
        "Office שומר ב־OneDrive שלך. הקובץ בפרויקט אינו מתעדכן. להחזרת העריכה: הורד מ־Office והעלה ל־work/. עותק חדש אינו מחליף עותקים קודמים."),
        { modal: true }, ...(existing ? [reopen, create] : [create]));
      if (!choice) return;
      const url = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
        title: text("Opening Office…", "פותח את Office…"), cancellable: false }, async () => {
        if (choice === reopen && existing) return operationClient.open(existing.copyId);
        // Take a fresh snapshot after consent; the user may have kept the dialog open.
        snapshot = await officeSnapshot(root.fsPath, file.fsPath, documents);
        return operationClient.copy(snapshot);
      });
      if (!await vscode.env.openExternal(vscode.Uri.parse(url))) throw new OfficeError("office_browser_not_opened");
    } catch (error) {
      const code = error instanceof OfficeError ? error.code : "office_unavailable";
      if (desktop) {
        const key = code === "office_work_file_required" || code === "office_local_unavailable" ? code : "openFailed";
        void vscode.window.showWarningMessage(officeText(getInterfaceLocale(), key));
        return;
      }
      if (["office_reconnect_required", "office_permission_required"].includes(code)) {
        const action = text("Connect Microsoft", "חיבור Microsoft");
        const message = code === "office_permission_required"
          ? text("Microsoft denied OneDrive access. Check the granted permissions or your organization's administrator policy, then reconnect.",
            "Microsoft חסמה את הגישה ל־OneDrive. בדוק את ההרשאות או את מדיניות מנהל הארגון, ולאחר התיקון חבר מחדש מחדש.")
          : text("Connect your Microsoft account to edit this file in Office.",
            "חבר את חשבון Microsoft שלך כדי לערוך את הקובץ ב־Office.");
        if (await vscode.window.showWarningMessage(message, action) === action) {
          try {
            const url = await account.startBrowserLink("office", getInterfaceLocale());
            if (!await vscode.env.openExternal(vscode.Uri.parse(url))) throw new OfficeError("office_browser_not_opened");
          } catch { void vscode.window.showWarningMessage(text("Microsoft sign-in could not open. Try again.", "לא ניתן לפתוח את ההתחברות ל־Microsoft. נסה שוב.")); }
        }
      } else {
        const reasons: Record<string, string> = {
          office_not_enabled: text("Office is not enabled for this account yet.", "Office עדיין אינו מופעל לחשבון זה."),
          office_account_inactive: text("Your EditorLM account is not active. Open My Account to check its status.", "חשבון EditorLM שלך אינו פעיל. פתח את החשבון שלי לבדיקת המצב."),
          office_work_file_required: text("Select a DOCX, XLSX or PPTX file inside work/ in your cloud project. Linked files are not supported.", "בחר קובץ DOCX, XLSX או PPTX מתוך work/ בפרויקט הענן. קישורים לקבצים אינם נתמכים."),
          office_file_size_or_type: text("Use an unencrypted DOCX, XLSX or PPTX file up to 20 MiB.", "נדרש קובץ DOCX, XLSX או PPTX לא מוצפן, עד 20 MiB."),
          office_file_changed: text("The file changed during reading. Finish saving and try again.", "הקובץ השתנה בזמן הקריאה. סיים לשמור ונסה שוב."),
          office_copy_uncertain: text("Upload completion could not be confirmed. Try Open existing OneDrive copy before creating another copy.", "לא ניתן לאשר שההעלאה הסתיימה. נסה לפתוח את העותק הקיים ב־OneDrive לפני יצירת עותק נוסף."),
          office_local_unavailable: officeText(getInterfaceLocale(), "office_local_unavailable"),
          office_copy_incomplete: text("The OneDrive copy is missing or incomplete. Check OneDrive; you can explicitly create a new copy.", "העותק ב־OneDrive חסר או לא הושלם. בדוק ב־OneDrive; ניתן לבחור במפורש יצירת עותק חדש."),
          office_storage_full: text("Your OneDrive storage is full.", "האחסון ב־OneDrive שלך מלא."),
          office_drive_required: text("Set up OneDrive for your Microsoft account first.", "יש להפעיל תחילה את OneDrive בחשבון Microsoft שלך."),
          office_try_later: text("Wait a moment before trying Office again.", "המתן רגע לפני ניסיון נוסף."),
          office_connection_changed: text("Your Microsoft connection changed. Select the file again to confirm the current account.", "חיבור Microsoft השתנה. בחר שוב את הקובץ כדי לאשר את החשבון הנוכחי."),
        };
        void vscode.window.showWarningMessage(reasons[code] ?? text("Office could not open. Try again shortly; your project file has not changed.", "לא ניתן לפתוח את Office כרגע. נסה שוב בהמשך; הקובץ בפרויקט לא השתנה."));
      }
    } finally { busy = false; }
  }));
}
