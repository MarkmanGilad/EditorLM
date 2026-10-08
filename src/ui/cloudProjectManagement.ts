import { CloudProjectTree } from "./cloudProjectTree.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { homedir } from "node:os";
import * as vscode from "vscode";
import { cloudDocumentsRoot, prepareSetupFolder } from "../project/setupFolder.js";
import { listCloudProjects, projectRenameTarget } from "../project/cloudProjects.js";
import { getEditorLmOpenFolderCommand } from "../core/editorLmProfile.js";
import { getInterfaceLocale, onInterfaceLocaleChanged } from "./interfaceLocale.js";

const pendingKey = "editorlm.projectManagement";
type Action = "open" | "rename" | "delete";
type Pending = { name?: string; action?: Action; locale: string; createdAt: number };

/** Native project tree and filesystem confirmations, never a Documents workspace. */
export function registerCloudProjectManagement(context: vscode.ExtensionContext): boolean {
  // The pinned code-server extension host can report Desktop even in the browser.
  const documents = cloudDocumentsRoot(process.platform, true, homedir());
  void vscode.commands.executeCommand("setContext", "editorlm.cloudProjectFolders", Boolean(documents));
  let busy = false;
  let tree: CloudProjectTree | undefined;
  const closeForManagement = async (pending: Omit<Pending, "createdAt">) => {
    const request = { ...pending, createdAt: Date.now() };
    await context.globalState.update(pendingKey, request);
    try {
      await vscode.commands.executeCommand("workbench.action.closeFolder");
      // Successful closure unloads this extension host. If a save prompt was
      // cancelled, expire the handoff in the still-running host instead.
      const timer = setTimeout(() => {
        if (context.globalState.get<Pending>(pendingKey)?.createdAt === request.createdAt)
          void context.globalState.update(pendingKey, undefined);
      }, 5000);
      context.subscriptions.push(new vscode.Disposable(() => clearTimeout(timer)));
    } catch (error) {
      await context.globalState.update(pendingKey, undefined);
      throw error;
    }
  };
  const open = async (target: string) => {
    const folder = await prepareSetupFolder(target, [], homedir(), true, documents);
    const request = getEditorLmOpenFolderCommand(vscode.Uri.file(folder), true);
    await vscode.commands.executeCommand(request.command, request.folder, request.options);
  };
  const run = async (pending?: Pending, create = false, resuming = false) => {
    if (!documents || busy) return;
    busy = true;
    const he = (pending?.locale ?? getInterfaceLocale()) === "he";
    const t = (en: string, hebrew: string) => he ? hebrew : en;
    try {
      const projects = await listCloudProjects(documents, homedir());
      if (create) {
        const newName = await vscode.window.showInputBox({
          title: t("New Project", "פרויקט חדש"),
          prompt: t("Enter a name for the new project folder in Documents.", "הזן שם לתיקיית הפרויקט החדשה בתוך Documents."),
          validateInput: async value => {
            let target: string;
            try { target = projectRenameTarget(documents, value); }
            catch { return t("Enter a folder name without slashes or a leading dot.", "הזן שם תיקייה ללא לוכסנים וללא נקודה בתחילתו."); }
            try { await fs.lstat(target); return t("A folder or file with this name already exists.", "כבר קיימים תיקייה או קובץ בשם זה."); }
            catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined
              : t("This folder name could not be checked.", "לא ניתן לבדוק את שם התיקייה."); }
          },
        });
        if (newName === undefined) return;
        const target = projectRenameTarget(documents, newName);
        await prepareSetupFolder(target, [], homedir(), false, documents, true);
        if (tree?.finishSelection(newName)) return;
        // Reuse account-bound choices and normal setup after opening the new folder.
        await vscode.commands.executeCommand("editorlm.openProjectFolder", target);
        return;
      }
      const name = pending?.name;
      if (!name) return;
      if (!projects.includes(name)) throw Error(t("This project is no longer available.", "הפרויקט אינו זמין עוד."));
      const target = await prepareSetupFolder(path.join(documents, name), [], homedir(), true, documents);
      const action = pending?.action;
      if (!action) return;
      if (action === "open") {
        if (!tree?.finishSelection(name)) await open(target);
        return;
      }
      // Renaming must not close the active project. Deletion retains its save/close handoff.
      if (vscode.workspace.workspaceFolders?.some(folder => folder.uri.fsPath === target)) {
        if (action === "rename") {
          void vscode.window.showErrorMessage(t(
            "Cannot rename the open project. Open another project, then rename this one.",
            "לא ניתן לשנות את שם הפרויקט הפתוח. יש לפתוח פרויקט אחר ואז לשנות את שם הפרויקט הזה.",
          ));
          return;
        }
        await closeForManagement({ name, action, locale: he ? "he" : "en" });
        return;
      }
      if (action === "rename") {
        const next = await vscode.window.showInputBox({ title: t("Rename project", "שינוי שם הפרויקט"), value: name,
          validateInput: value => { try { projectRenameTarget(documents, value); return undefined; }
            catch { return t("Enter a folder name without slashes or a leading dot.", "הזן שם תיקייה ללא לוכסנים וללא נקודה בתחילתו."); } } });
        if (next === undefined || next === name) { if (resuming) await open(target); return; }
        const destination = projectRenameTarget(documents, next);
        await prepareSetupFolder(target, [], homedir(), true, documents);
        await vscode.workspace.fs.rename(vscode.Uri.file(target), vscode.Uri.file(destination), { overwrite: false });
        if (resuming) await open(destination);
      } else {
        const confirm = t("Delete permanently", "מחק לצמיתות");
        const accepted = await vscode.window.showWarningMessage(t(`Permanently delete project “${name}” and all its files?`, `למחוק לצמיתות את הפרויקט ״${name}״ ואת כל הקבצים שבו?`),
          { modal: true, detail: t("This cannot be undone.", "לא ניתן לבטל את המחיקה.") }, confirm);
        if (accepted !== confirm) { if (resuming) await open(target); return; }
        await prepareSetupFolder(target, [], homedir(), true, documents);
        await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: false });
      }
    } catch (error) {
      void vscode.window.showErrorMessage(t("Project action failed: ", "פעולת הפרויקט נכשלה: ") + (error instanceof Error ? error.message : String(error)));
    } finally { busy = false; tree?.refresh(); }
  };
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.manageProjectFolders", () => tree?.show()));
  if (!documents) return false;
  tree = new CloudProjectTree(documents, homedir(), (action, name) => run(action === "create" ? undefined : { action, name, locale: getInterfaceLocale(), createdAt: Date.now() }, action === "create"));
  context.subscriptions.push(tree);
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.selectProjectFolder", async () => {
    const name = await tree!.choose();
    return name === undefined ? undefined : path.join(documents, name);
  }));
  const refreshButton = () => {
    tree?.refresh();
    void vscode.commands.executeCommand("setContext", "editorlm.interfaceLocale", getInterfaceLocale());
  };
  refreshButton();
  context.subscriptions.push(onInterfaceLocaleChanged(refreshButton));
  const roots = vscode.workspace.workspaceFolders;
  if (roots?.some(folder => folder.uri.scheme !== "file" || path.dirname(folder.uri.fsPath) !== documents)) {
    // A stale URL or recent-folder entry must not start setup/processing at library level.
    void closeForManagement({ locale: getInterfaceLocale() }).catch(error => {
      void vscode.window.showErrorMessage(String(error));
    });
    return true;
  }
  // A new project restores its own Explorer layout, which may have this view
  // collapsed. Reveal it once on entry; later refreshes must respect manual hiding.
  if (roots?.length) {
    void tree.show().catch(error => {
      void vscode.window.showErrorMessage(String(error));
    });
  }
  const pending = context.globalState.get<Pending>(pendingKey);
  if (pending && !roots?.length && Number.isFinite(pending.createdAt)
    && Date.now() - pending.createdAt >= 0 && Date.now() - pending.createdAt < 120_000
    && (!pending.action || ["open", "rename", "delete"].includes(pending.action))) {
    void context.globalState.update(pendingKey, undefined).then(() => pending.action ? run(pending, false, true) : tree?.show());
  } else if (pending) {
    void context.globalState.update(pendingKey, undefined);
  }
  return false;
}
