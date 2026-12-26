import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { OfficeError } from "../gateway/officeClient.js";
import { ExternalPdfViewer, openSystemPdf } from "../integrations/externalPdf.js";
import { listTemplates, officeAppFor, openOfficeFile, personalTemplateFolders, projectOfficeFile, templateExtensions, type OfficeApp } from "../integrations/localOffice.js";
import { ManagedToolError, ManagedToolService } from "../tools/managedToolService.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { getInterfaceLocale, onInterfaceLocaleChanged } from "./interfaceLocale.js";

const appNames: Record<OfficeApp, string> = { word: "Word", excel: "Excel", powerpoint: "PowerPoint" };
const extensions: Record<OfficeApp, string> = { word: ".docx", excel: ".xlsx", powerpoint: ".pptx" };
export const officeLauncherViewType = "editorlm.officeLauncher";
const launcherPatterns: Record<string, string> = { "**/work/**/*.docx": "word", "**/work/**/*.xlsx": "excel", "**/work/**/*.pptx": "powerpoint" };

function text(en: string, he: string): string { return getInterfaceLocale() === "he" ? he : en; }

function selectedUri(selected?: vscode.Uri): vscode.Uri | undefined {
  if (selected instanceof vscode.Uri) return selected;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri } | undefined;
  return input?.uri ?? vscode.window.activeTextEditor?.document.uri;
}

function projectRoot(uri: vscode.Uri | undefined): string {
  const root = uri && vscode.workspace.getWorkspaceFolder(uri)?.uri;
  if (!vscode.workspace.isTrusted || !uri || !root || uri.scheme !== "file" || root.scheme !== "file") throw new OfficeError("office_work_file_required");
  return root.fsPath;
}

function officeMessage(error: unknown): string {
  const code = error instanceof OfficeError || error instanceof ManagedToolError ? error.code : "office_unavailable";
  const reasons: Record<string, string> = {
    office_local_unavailable: text("The Microsoft Office app for this document could not open. Check that it is installed on this computer.", "לא ניתן לפתוח את יישום Microsoft Office המתאים למסמך. יש לבדוק שהוא מותקן במחשב."),
    office_work_file_required: text("Select a Word, Excel or PowerPoint file inside work/.", "בחר קובץ Word, ‏Excel או PowerPoint מתוך work/."),
    office_source_file_required: text("Select a Word, Excel or PowerPoint file inside sources/.", "בחר קובץ Word, ‏Excel או PowerPoint מתוך sources/."),
    office_read_only_unavailable: text("Read-only opening is available on Windows.", "פתיחה לקריאה בלבד זמינה ב־Windows."),
    office_file_exists: text("A file with this name already exists. Choose another name.", "כבר קיים קובץ בשם הזה. בחר שם אחר."),
    office_template_invalid: text("The selected template could not be read.", "לא ניתן לקרוא את התבנית שנבחרה."),
  };
  if (error instanceof ManagedToolError && !reasons[code]) return error.message;
  return reasons[code] ?? text("The Office document could not be opened. Try again.", "לא ניתן לפתוח את מסמך ה־Office. נסה שוב.");
}

async function openInOffice(selected: vscode.Uri | undefined, readOnly: boolean): Promise<void> {
  try {
    const uri = selectedUri(selected);
    const root = projectRoot(uri);
    const { file, app } = await projectOfficeFile(root, uri!.fsPath, readOnly ? "sources" : "work");
    await openOfficeFile(file, app, readOnly);
  } catch (error) {
    void vscode.window.showWarningMessage(officeMessage(error));
  }
}

interface TemplateChoice extends vscode.QuickPickItem { template?: string; templateLabel?: string }

async function templateChoices(root: string, app: OfficeApp, hebrew: boolean): Promise<TemplateChoice[]> {
  const separator = (label: string): TemplateChoice => ({ label, kind: vscode.QuickPickItemKind.Separator });
  const choices: TemplateChoice[] = [];
  const managedHebrew = path.join(root, ".editorlm", "templates", "defaults", "Hebrew-Template.dotx");
  const blankTemplate = app === "word" && hebrew && await fs.access(managedHebrew).then(() => true, () => false) ? managedHebrew : undefined;
  choices.push({ label: text("Blank", "ריק"), description: text("Empty document in the project's document language", "מסמך ריק בשפת המסמכים של הפרויקט"),
    template: blankTemplate, templateLabel: "blank" });
  const group = (label: string, files: string[], base: string) => {
    if (!files.length) return;
    choices.push(separator(label));
    for (const file of files) {
      choices.push({ label: path.basename(file, path.extname(file)), description: path.relative(base, path.dirname(file)) || undefined, detail: path.extname(file).slice(1).toUpperCase(),
        template: file, templateLabel: path.basename(file, path.extname(file)) });
    }
  };
  const extensionsFor = templateExtensions[app];
  group(text("EditorLM templates", "תבניות EditorLM"), (await listTemplates(path.join(root, ".editorlm", "templates"), extensionsFor.personal, 3)), path.join(root, ".editorlm", "templates"));
  group(text("Project templates (sources/templates)", "תבניות הפרויקט (sources/templates)"), await listTemplates(path.join(root, "sources", "templates"), extensionsFor.project, 3), path.join(root, "sources", "templates"));
  const personal: string[] = [];
  let personalBase = "";
  for (const folder of await personalTemplateFolders(app)) {
    personal.push(...await listTemplates(folder, extensionsFor.personal));
    personalBase ||= folder;
  }
  group(text("My Office templates", "התבניות האישיות שלי ב־Office"), personal, personalBase);
  return choices;
}

async function targetFolder(root: string, selected: vscode.Uri | undefined): Promise<string> {
  const work = path.join(root, "work");
  const resolved = path.resolve(selected?.scheme === "file" ? selected.fsPath : work);
  const relative = path.relative(work, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return work;
  const folder = await fs.stat(resolved).then(info => info.isDirectory(), () => false) ? resolved : path.dirname(resolved);
  return path.relative(work, folder).startsWith("..") ? work : folder;
}

async function createDocument(app: OfficeApp, selected?: vscode.Uri): Promise<void> {
  try {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const uri = selected ?? folders[0]?.uri;
    const root = projectRoot(uri);
    await fs.access(path.join(root, "work"));
    const settings = await readProjectSettings(root);
    const hebrew = settings?.artifact === "Hebrew";
    const choice = await vscode.window.showQuickPick(await templateChoices(root, app, hebrew), {
      title: text(`New ${appNames[app]} document`, `מסמך ${appNames[app]} חדש`),
      placeHolder: text("Choose a template", "בחר תבנית"), matchOnDescription: true,
    });
    if (!choice) return;
    const folder = await targetFolder(root, selected);
    const defaultName = text("New document", "מסמך חדש");
    const name = await vscode.window.showInputBox({
      title: text(`New ${appNames[app]} document`, `מסמך ${appNames[app]} חדש`),
      prompt: text(`File name, saved in ${path.relative(root, folder).replaceAll("\\", "/")}/`, `שם הקובץ, יישמר ב־${path.relative(root, folder).replaceAll("\\", "/")}/`),
      value: defaultName,
      validateInput: value => /^[^<>:"/\\|?*\u0000-\u001f]+$/.test(value.trim()) && !/^\.+$/.test(value.trim()) && value.trim().length <= 150 ? undefined
        : text("Use a file name without / \\ : * ? \" < > |", "יש להשתמש בשם קובץ ללא / \\ : * ? \" < > |"),
    });
    if (!name) return;
    const stem = name.trim().replace(new RegExp(`\\${extensions[app]}$`, "i"), "");
    const output = path.relative(root, path.join(folder, stem + extensions[app])).split(path.sep).join("/");
    const service = new ManagedToolService(root, async () => { throw new OfficeError("office_unavailable"); });
    await service.officeLive({ operation: "create_document", kind: app, output, template: choice.template, template_label: choice.templateLabel, language: hebrew ? "he" : "en" });
    const created = path.join(root, ...output.split("/"));
    if (process.platform === "win32" || process.platform === "darwin") {
      await openOfficeFile(created, app).catch(() => vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(created)));
    } else {
      await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(created));
    }
    void vscode.window.setStatusBarMessage(text(`Created ${output}`, `נוצר ${output}`), 5000);
  } catch (error) {
    void vscode.window.showWarningMessage(officeMessage(error));
  }
}

/** Optional double-click route: a tiny editor that hands the file to Office and closes itself. */
class OfficeLauncher implements vscode.CustomReadonlyEditorProvider {
  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument { return { uri, dispose() {} }; }
  async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    const app = officeAppFor(document.uri.fsPath);
    panel.webview.html = `<!doctype html><meta charset="utf-8"><body style="font-family:var(--vscode-font-family);padding:24px">${text(`Opening in ${app ? appNames[app] : "Office"}…`, `נפתח ב־${app ? appNames[app] : "Office"}…`)}</body>`;
    await openInOffice(document.uri, false);
    setTimeout(() => panel.dispose(), 1200);
  }
}

async function applyDoubleClickPreference(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length || !vscode.workspace.isTrusted) return;
  const office = vscode.workspace.getConfiguration("editorlm").get<string>("office.doubleClickOpens") === "office";
  const workbench = vscode.workspace.getConfiguration("workbench");
  const current = { ...(workbench.inspect<Record<string, string>>("editorAssociations")?.workspaceValue ?? {}) };
  let changed = false;
  for (const pattern of Object.keys(launcherPatterns)) {
    if (office && current[pattern] !== officeLauncherViewType) { current[pattern] = officeLauncherViewType; changed = true; }
    if (!office && current[pattern] === officeLauncherViewType) { delete current[pattern]; changed = true; }
  }
  if (changed) await workbench.update("editorAssociations", Object.keys(current).length ? current : undefined, vscode.ConfigurationTarget.Workspace);
}

export function registerOfficeDocumentCommands(context: vscode.ExtensionContext): void {
  const locale = () => void vscode.commands.executeCommand("setContext", "editorlm.interfaceLocale", getInterfaceLocale());
  locale();
  context.subscriptions.push(onInterfaceLocaleChanged(locale));
  for (const suffix of ["", "He"]) {
    for (const app of ["Word", "Excel", "PowerPoint"]) {
      context.subscriptions.push(vscode.commands.registerCommand(`editorlm.openIn${app}${suffix}`, (uri?: vscode.Uri) => openInOffice(uri, false)));
    }
    context.subscriptions.push(vscode.commands.registerCommand(`editorlm.openReadOnlyInOffice${suffix}`, (uri?: vscode.Uri) => openInOffice(uri, true)));
    context.subscriptions.push(vscode.commands.registerCommand(`editorlm.newWordDocument${suffix}`, (uri?: vscode.Uri) => createDocument("word", uri)));
    context.subscriptions.push(vscode.commands.registerCommand(`editorlm.newExcelWorkbook${suffix}`, (uri?: vscode.Uri) => createDocument("excel", uri)));
    context.subscriptions.push(vscode.commands.registerCommand(`editorlm.newPowerPointPresentation${suffix}`, (uri?: vscode.Uri) => createDocument("powerpoint", uri)));
  }
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(officeLauncherViewType, new OfficeLauncher(), { supportsMultipleEditorsPerDocument: false }));
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return;
  registerExternalPdfCommands(context, new ExternalPdfViewer(openSystemPdf, url => vscode.env.openExternal(vscode.Uri.parse(url))));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration("editorlm.office.doubleClickOpens")) void applyDoubleClickPreference().catch(() => undefined);
  }));
  void applyDoubleClickPreference().catch(() => undefined);
}

/** Keep file selection, project trust and progress in the editor. Only the
 * external file association and the browser depend on the host platform. */
export function registerExternalPdfCommands(context: Pick<vscode.ExtensionContext, "subscriptions">, pdf: ExternalPdfViewer): void {
  context.subscriptions.push(pdf);
  for (const suffix of ["", "He"]) {
    context.subscriptions.push(vscode.commands.registerCommand(`editorlm.openPdfExternally${suffix}`, async (selected?: vscode.Uri) => {
      try {
        const uri = selectedUri(selected);
        const root = projectRoot(uri);
        await vscode.window.withProgress({location: vscode.ProgressLocation.Window,
          title: text("Opening PDF…", "פותחים את קובץ ה־PDF…")}, () => pdf.open(root, uri!.fsPath));
      } catch {
        void vscode.window.showWarningMessage(text(
          "Could not open this PDF in an external viewer or browser.",
          "לא ניתן לפתוח את קובץ ה־PDF במציג חיצוני או בדפדפן.",
        ));
      }
    }));
  }
}
