/** Independently installable cloud add-on: no main-extension replacement,
 * account-service dependency, startup processing, or project upgrade. */
import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { homedir, tmpdir } from "node:os";
import { cloudDocumentsRoot, hasExistingEditorLmProject, prepareSetupFolder } from "../project/setupFolder.js";
import { listCloudProjects } from "../project/cloudProjects.js";
import { estimateProjectSize, packProject, packageSuffix, TransferPackageError } from "../project/transfer/package.js";
import { createProjectDownloadServer } from "../project/transfer/downloadServer.js";

export function activate(context: vscode.ExtensionContext): void {
  let busy = false;
  let current: Awaited<ReturnType<typeof createProjectDownloadServer>> | undefined;
  context.subscriptions.push({ dispose: () => current?.dispose().catch(() => undefined) });
  const run = async (argument: unknown, he: boolean) => {
    const t = (en: string, hebrew: string) => he ? hebrew : en;
    if (busy) { void vscode.window.showInformationMessage(t("A project export is already running.", "ייצוא פרויקט כבר מתבצע.")); return; }
    busy = true;
    let scratch: string | undefined;
    try {
      const home = homedir(), documents = cloudDocumentsRoot(process.platform, true, home);
      if (!documents) throw Error(t("Project download is available in the EditorLM cloud workspace.", "הורדת פרויקט זמינה בסביבת הענן של EditorLM."));
      const projects = await listCloudProjects(documents, home);
      let name = typeof argument === "string" && projects.includes(argument) ? argument : undefined;
      if (!name) name = await vscode.window.showQuickPick(projects, { title: t("Download project ZIP", "הורדת פרויקט כ־ZIP") });
      if (!name) return;
      const root = await prepareSetupFolder(path.resolve(documents, name), [], home, true, home);
      if (!await hasExistingEditorLmProject(root)) throw new TransferPackageError("project_not_initialized", "Not an EditorLM project.");
      if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === "file"
        && (doc.uri.fsPath === root || doc.uri.fsPath.startsWith(root + path.sep)))) {
        throw Error(t("Save the project's open files before downloading it.", "יש לשמור את הקבצים הפתוחים בפרויקט לפני הורדתו."));
      }
      // One live package per window. Old link expiry is explicit; no user files removed.
      await current?.dispose(); current = undefined;
      scratch = await fs.mkdtemp(path.join(tmpdir(), "editorlm-project-download-"));
      await fs.chmod(scratch, 0o700);
      const file = path.join(scratch, "project.editorlm-project.zip");
      const estimate = await estimateProjectSize(root);
      const space = await fs.statfs(scratch);
      let indexBytes = 0;
      try { indexBytes = (await fs.stat(path.join(root, ".editorlm/index.sqlite"))).size; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (estimate.bytes * 1.1 + indexBytes + 64 * 1024 ** 2 > space.bavail * space.bsize)
        throw Error(t("There is not enough temporary disk space to export this project.", "אין די מקום זמני בדיסק לייצוא הפרויקט."));
      const version = vscode.extensions.getExtension("editorlm.editorlm")?.packageJSON.version ?? "unknown";
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
        title: t("Preparing project ZIP…", "מכין ZIP של הפרויקט…"), cancellable: true }, async (progress, token) => {
        await packProject(root, file, { projectName: path.basename(name!), editorlmVersion: version,
          preserveProjectFormat: true, progress: done => {
            if (token.isCancellationRequested) throw Error(t("Export cancelled.", "הייצוא בוטל."));
            progress.report({ message: `${done.files}/${estimate.files}` });
          } });
        if (token.isCancellationRequested) throw Error(t("Export cancelled.", "הייצוא בוטל."));
      });
      const ownedScratch = scratch;
      current = await createProjectDownloadServer(file, path.basename(name) + packageSuffix, {
        onDispose: () => fs.rm(ownedScratch, { recursive: true, force: true }),
      });
      scratch = undefined; // The endpoint owns cleanup until expiry or window disposal.
      try {
        const external = await vscode.env.asExternalUri(vscode.Uri.parse(current.url));
        if (!await vscode.env.openExternal(external)) throw Error(t("The browser could not open the download.", "לא ניתן לפתוח את ההורדה בדפדפן."));
      } catch (error) { await current.dispose(); current = undefined; throw error; }
      void vscode.window.showInformationMessage(t(
        "The project ZIP is ready in your browser. Existing processing and embeddings are preserved; no upgrade or reprocessing was run. The download link expires in one hour or when this window closes.",
        "קובץ הפרויקט מוכן להורדה בדפדפן. העיבוד וההטמעות הקיימים נשמרו; לא בוצעו שדרוג או עיבוד מחדש. קישור ההורדה תקף לשעה או עד לסגירת חלון העורך."));
    } catch (error) {
      const code = error instanceof TransferPackageError ? error.code : undefined;
      const message = code === "processing_in_progress" ? t("Wait for source processing and embedding to finish, then download again.", "יש להמתין לסיום עיבוד המקורות וההטמעה ולנסות שוב.")
        : code === "transfer_project_changed" ? t("The project changed during export. Let editing and processing finish, then retry.", "הפרויקט השתנה בזמן הייצוא. יש להמתין לסיום העריכה והעיבוד ולנסות שוב.")
        : error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message);
    } finally {
      if (scratch) await fs.rm(scratch, { recursive: true, force: true });
      busy = false;
    }
  };
  for (const he of [false, true]) context.subscriptions.push(vscode.commands.registerCommand(
    `editorlm.project.downloadZip${he ? "He" : ""}`, argument => run(argument, he)));
}
