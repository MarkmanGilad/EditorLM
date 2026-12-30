/** Project transfer actions in the native Projects view: export/import of a
 * package file, and send/receive between EditorLM accounts through the
 * temporary transfer container. No second explorer or editor is introduced. */
import * as fs from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { cloudDocumentsRoot, hasDesktopProjectShell } from "../project/setupFolder.js";
import { hasUsageConsent } from "../core/usageConsent.js";
import { desktopSession } from "../gateway/desktopSession.js";
import { readProjectIdentity } from "../usage/projectIdentity.js";
import { ZipFormatError } from "../project/transfer/zip.js";
import { listCloudProjects, projectRenameTarget } from "../project/cloudProjects.js";
import { estimateProjectSize, packProject, packageSuffix, projectTransferBlockers, readTransferManifest, readProjectArchive, unpackProject, unpackProjectArchive, TransferPackageError, type ProjectArchive } from "../project/transfer/package.js";
import { ProjectTransferClient, TransferRequestError, downloadBlob, fileSha256, uploadBlob, type TransferRecordView } from "../project/transfer/transferClient.js";
import { getInterfaceLocale } from "./interfaceLocale.js";

export interface TransferAccount {
  getActiveAccessToken(forceRefresh?: boolean): Promise<string>;
  getSignedInEmail(): Promise<string | undefined>;
}

export interface TransferRegistration {
  pendingCount(): number;
  onDidChangePending: vscode.Event<number>;
  refreshInbox(): Promise<void>;
  dispose(): void;
}

interface Options {
  documents?: string;
  home?: string;
  client?: ProjectTransferClient;
  editorlmVersion: string;
  refreshProjects?: () => void;
  pollIntervalMs?: number;
  scratchRoot?: string;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${Math.ceil(bytes / 1024)} KiB`;
}

export function transferErrorMessage(error: unknown, locale: string): string {
  const he = locale === "he";
  if (error instanceof ZipFormatError) return he ? "ארכיון ה־ZIP נכשל בבדיקת השלמות או הנתיבים." : "ZIP integrity or path checks failed.";
  const code = error instanceof TransferRequestError || error instanceof TransferPackageError ? error.code
    : error instanceof Error && /^[a-z0-9_]+$/.test(error.message) ? error.message : undefined;
  const messages: Record<string, [string, string]> = {
    transfer_recipient_unknown: ["No EditorLM account exists for this email. Ask the recipient to register first.", "לא קיים חשבון EditorLM למייל הזה. בקש מהנמען להירשם תחילה."],
    transfer_recipient_check_unavailable: ["Recipient lookup is not available yet. Try again later or export the project to a file.", "בדיקת הנמען אינה זמינה כרגע. נסה שוב מאוחר יותר או ייצא את הפרויקט לקובץ."],
    transfers_unavailable: ["Project transfer is not enabled on this service yet. Export the project to a file instead.", "העברת פרויקטים עדיין אינה מופעלת בשירות. ייצא את הפרויקט לקובץ במקום."],
    transfer_too_large: ["The project exceeds the current transfer size limit. Export it to a file instead.", "הפרויקט חורג ממגבלת הגודל הנוכחית להעברה. ייצא אותו לקובץ במקום."],
    transfer_package_too_large: ["The project exceeds the current transfer size limit. Export it to a file instead.", "הפרויקט חורג ממגבלת הגודל הנוכחית להעברה. ייצא אותו לקובץ במקום."],
    transfer_quota_exceeded: ["You have reached the limit of open transfers. Cancel or wait for earlier transfers first.", "הגעת למכסת המשלוחים הפתוחים. בטל או המתן לסיום משלוחים קודמים."],
    transfer_sender_self: ["Choose another account as the recipient.", "בחר חשבון אחר כנמען."],
    transfer_not_found: ["This transfer is no longer available.", "המשלוח אינו זמין עוד."],
    transfer_expired: ["This transfer has expired.", "תוקף המשלוח פג."],
    transfer_cancelled: ["The transfer was cancelled.", "ההעברה בוטלה."],
    transfer_link_rejected: ["The storage link was rejected. Start the transfer again.", "קישור האחסון נדחה. התחל את ההעברה מחדש."],
    transfer_service_unavailable: ["EditorLM could not reach the transfer service. Try again in a minute.", "לא ניתן להתחבר לשירות ההעברות כרגע. נסה שוב בעוד דקה."],
    transfer_download_corrupt: ["The downloaded package failed verification and was discarded.", "החבילה שהורדה נכשלה באימות ונמחקה."],
    transfer_content_mismatch: ["The package content does not match its manifest. It was not imported.", "תוכן החבילה אינו תואם לתיאור שלה. הייבוא בוטל."],
    transfer_format_unknown: ["Choose a ZIP of one complete EditorLM project, including its hidden .editorlm folder.", "בחר ZIP של פרויקט EditorLM שלם אחד, כולל תיקיית ‎.editorlm הנסתרת."],
    transfer_format_version_unsupported: ["This package was created by a newer EditorLM. Update EditorLM before importing it.", "החבילה נוצרה בגרסה חדשה יותר של EditorLM. עדכן את EditorLM לפני הייבוא."],
    transfer_target_exists: ["A folder with this name already exists.", "כבר קיימת תיקייה בשם זה."],
    transfer_target_invalid: ["Choose a regular ZIP file outside this project.", "בחרו קובץ ZIP רגיל מחוץ לפרויקט."],
    transfer_nested_project: ["This folder contains another project's data. Keep the two projects in separate folders.", "התיקייה כוללת נתונים של פרויקט נוסף. שמרו את שני הפרויקטים בתיקיות נפרדות."],
    transfer_project_destination: ["Choose a folder outside all EditorLM projects.", "בחרו תיקייה מחוץ לכל פרויקט של EditorLM."],
    transfer_local_project: ["Open one initialized, trusted project with your active desktop account.", "פתחו פרויקט מאותחל אחד בסביבת עבודה מהימנה עם חשבון פעיל."],
    transfer_tagging_missing: ["The ZIP contains tag backups but the active tagging database is missing. Restore the tags in the source project, then export again.", "ב־ZIP נמצאו גיבויי תגיות, אך מסד התגיות חסר. שחזרו את התגיות בפרויקט המקורי וייצאו אותו שוב."],
    transfer_tagging_invalid: ["The tagging data failed verification. Check the project and use a valid backup.", "אימות התיוגים נכשל. בדקו את הפרויקט והשתמשו בגיבוי תקין."],
    transfer_tagging_identity: ["The tagging identity or path does not match this project. Import stopped.", "זהות התיוגים או הנתיב אינם מתאימים לפרויקט. הייבוא נעצר."],
    transfer_tagging_backup_failed: ["Could not preserve the original tagging files. Import stopped.", "לא ניתן לשמור את קובצי התיוג המקוריים. הייבוא נעצר."],
    transfer_symlink_unsupported: ["The project contains a symbolic link, which cannot be transferred.", "הפרויקט מכיל קישור סימבולי שלא ניתן להעביר."],
    processing_in_progress: ["Source processing is still running. Wait for it to finish before transferring.", "עיבוד המקורות עדיין רץ. המתן לסיומו לפני ההעברה."],
    transfer_project_changed: ["The project changed while being packed. Wait for processing and editing to finish, then retry.", "הפרויקט השתנה בזמן האריזה. המתן לסיום העיבוד והעריכה ונסה שוב."],
    transfer_expansion_limit: ["This package exceeds the safe import limits (100 GiB or 100,000 entries).", "החבילה חורגת מגבולות הייבוא הבטוח: 100 GiB או 100,000 פריטים."],
    transfer_disk_space: ["There is not enough free disk space to import this project.", "אין מספיק מקום פנוי בדיסק לייבוא הפרויקט."],
    project_recovery_required: ["This project needs recovery before it can be transferred.", "הפרויקט דורש שחזור לפני שניתן להעביר אותו."],
    project_not_initialized: ["This folder is not an initialized EditorLM project.", "התיקייה אינה פרויקט EditorLM מאותחל."],
  };
  const known = code && messages[code];
  if (known) return he ? known[1] : known[0];
  return error instanceof Error ? error.message : String(error);
}

export function registerCloudProjectTransfer(context: vscode.ExtensionContext, account: TransferAccount, options: Options): TransferRegistration {
  const home = options.home ?? homedir();
  const desktop = Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE);
  const documents = desktop ? undefined : options.documents ?? cloudDocumentsRoot(process.platform, true, home);
  const client = options.client ?? new ProjectTransferClient(account);
  const scratchRoot = options.scratchRoot ?? path.join(tmpdir(), "editorlm-transfers");
  const changed = new vscode.EventEmitter<number>();
  let pending = 0;
  let busy = false;
  let disposed = false;
  const t = (en: string, he: string) => getInterfaceLocale() === "he" ? he : en;
  const fail = (error: unknown) => { void vscode.window.showErrorMessage(t("Project transfer failed: ", "העברת הפרויקט נכשלה: ") + transferErrorMessage(error, getInterfaceLocale())); };

  const tagPrivacy = () => t(
    "Current tags, private notes, passages awaiting review and the original wording of saved passages are included. Undo history and automatic tag backups are omitted. Source files, drafts and reports in work/ may still contain text you removed from tags.",
    "העותק כולל תיוגים קיימים, הערות אישיות, קטעים שממתינים לבדיקה ואת הנוסח המקורי של קטעים שמורים. היסטוריית הביטול וגיבויי התיוג האוטומטיים יושמטו. ייתכן שטקסט שהסרתם מהתיוגים נשאר במקורות, בטיוטות ובדוחות בתיקיית work/.");
  const tagRecovery = (downloadedSha256?: string) => ({
    directory: path.join(context.globalStorageUri?.scheme === "file" ? context.globalStorageUri.fsPath : path.join(home, ".local", "share", "EditorLM"), "tag-recovery"),
    downloadedSha256,
    async confirmWithoutTags() {
      const cancel = { label:t("Cancel", "ביטול") };
      const proceed = { label:t("Import without tags", "ייבוא ללא תיוגים") };
      const choice = await vscode.window.showQuickPick([cancel, proceed], {
        title: t("The tagging database is damaged. The rest of the project passed verification.",
          "מסד התיוגים פגום. יתר הפרויקט עבר את הבדיקות."),
        placeHolder: t("Continuing saves a private recovery copy and omits tags, highlights and notes.",
          "אם תמשיכו, יישמר עותק שחזור פרטי והפרויקט ייובא ללא תיוגים, הדגשות והערות."),
        ignoreFocusOut:true
      });
      return choice === proceed;
    },
    saved(directory: string) {
      void vscode.window.showWarningMessage(t(
        "Tags, highlights and notes will be omitted. Verified recovery files were saved in " + directory,
        "התיוגים, ההדגשות וההערות לא ייובאו. קובצי שחזור מאומתים נשמרו בתיקייה " + directory));
    },
  });

  // This command is also callable independently of the palette context key.
  // Resolve and recheck the single trusted folder, immutable ID and local
  // desktop session. Never use a command argument as the source path.
  async function localProject() {
    const folders = vscode.workspace.workspaceFolders;
    if (!desktop || disposed || !vscode.workspace.isTrusted || folders?.length !== 1 ||
        folders[0]!.uri.scheme !== "file" || folders[0]!.uri.authority) return;
    const root = folders[0]!.uri.fsPath;
    try {
      if (!(await fs.lstat(root)).isDirectory() || !(await fs.lstat(path.join(root, ".editorlm"))).isDirectory()
          || !await hasDesktopProjectShell(root) || !await hasUsageConsent()) return;
      return {root, id:readProjectIdentity(root).id};
    } catch { return; }
  }

  async function authorizedLocalProject() {
    const project = await localProject();
    const session = project && await desktopSession("session").catch(() => undefined);
    const current = vscode.workspace.workspaceFolders;
    if (!project || !session || disposed || !vscode.workspace.isTrusted || current?.length !== 1 ||
        current[0]!.uri.scheme !== "file" || current[0]!.uri.authority || current[0]!.uri.fsPath !== project.root)
      throw new TransferPackageError("transfer_local_project", "A trusted open project is required.");
    return {...project, owner:session.userId};
  }

  let projectCheck = 0;
  const updateLocalAvailability = async () => {
    const revision = ++projectCheck;
    const project = await localProject();
    if (revision === projectCheck && !disposed)
      await vscode.commands.executeCommand("setContext", "editorlm.desktopProjectExport", !!project);
  };
  if (desktop) {
    const refresh = () => { void updateLocalAvailability(); };
    refresh();
    const watcher = vscode.workspace.createFileSystemWatcher?.("**/.editorlm/{project-identity.json,PROJECT_MAP.md,PROJECT_SETTINGS.md}");
    if (watcher) context.subscriptions.push(watcher, watcher.onDidCreate(refresh), watcher.onDidDelete(refresh), watcher.onDidChange(refresh));
    if (vscode.workspace.onDidGrantWorkspaceTrust) context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(refresh));
    if (vscode.workspace.onDidChangeWorkspaceFolders) context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(refresh));
    if (vscode.window.onDidChangeWindowState)
      context.subscriptions.push(vscode.window.onDidChangeWindowState(event => { if (event.focused) refresh(); }));
  }

  const scratchFile = async () => {
    await fs.mkdir(scratchRoot, { recursive: true });
    return path.join(scratchRoot, `${randomBytes(8).toString("hex")}${packageSuffix}`);
  };

  const openProjectName = () => {
    if (!documents) return undefined;
    const root = vscode.workspace.workspaceFolders?.find(folder => folder.uri.scheme === "file" && path.dirname(folder.uri.fsPath) === documents);
    return root ? path.basename(root.uri.fsPath) : undefined;
  };

  /** A project argument from the tree, else the open project, else a pick. */
  const chooseProject = async (argument: unknown, title: string): Promise<string | undefined> => {
    if (!documents) return undefined;
    const projects = await listCloudProjects(documents, home);
    if (typeof argument === "string" && projects.includes(argument)) return argument;
    const open = openProjectName();
    if (open && projects.includes(open) && projects.length === 1) return open;
    const pick = await vscode.window.showQuickPick(projects.map(name => ({ label: name, description: name === open ? t("Open", "פתוח") : undefined })), { title });
    return pick?.label;
  };

  const checkBlockers = async (root: string) => {
    const blockers = await projectTransferBlockers(root);
    if (blockers.length) throw new Error(blockers[0]);
  };

  const chooseNewName = async (suggested: string): Promise<string | undefined> => {
    if (!documents) return undefined;
    const existing = new Set(await listCloudProjects(documents, home));
    let candidate = suggested;
    for (let index = 2; existing.has(candidate); index++) candidate = `${suggested} (${index})`;
    return vscode.window.showInputBox({
      title: t("Project name", "שם הפרויקט"), value: candidate,
      prompt: t("Enter the folder name for the received project in Documents.", "הזן את שם התיקייה לפרויקט שהתקבל בתוך Documents."),
      validateInput: async value => {
        let target: string;
        try { target = projectRenameTarget(documents, value); }
        catch { return t("Enter a folder name without slashes or a leading dot.", "הזן שם תיקייה ללא לוכסנים וללא נקודה בתחילתו."); }
        try { await fs.lstat(target); return t("A folder or file with this name already exists.", "כבר קיימים תיקייה או קובץ בשם זה."); }
        catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : t("This folder name could not be checked.", "לא ניתן לבדוק את שם התיקייה."); }
      },
    });
  };

  const offerOpen = (name: string) => {
    const open = t("Open project", "פתיחת הפרויקט");
    // The completed import must release its transfer lock even while this
    // nonmodal notification remains in the notification center.
    void Promise.resolve(vscode.window.showInformationMessage(t(`Project “${name}” is ready in Documents.`, `הפרויקט ״${name}״ מוכן ב־Documents.`), open))
      .then(async choice => {
        if (choice === open) await vscode.commands.executeCommand("editorlm.project.open", name);
      }).catch(error => {
        void vscode.window.showErrorMessage(t("Could not open the imported project: ", "לא ניתן לפתוח את הפרויקט שיובא: ") + transferErrorMessage(error, getInterfaceLocale()));
      });
  };

  const withProgress = <T>(title: string, action: (progress: vscode.Progress<{ message?: string; increment?: number }>, token: vscode.CancellationToken) => Promise<T>) =>
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, action);

  const importPackage = async (file: string, manifest: ProjectArchive, logLines: string[], localArchive = false, downloadedSha256?: string): Promise<string | undefined> => {
    if (!documents) return undefined;
    const name = await chooseNewName(manifest.projectName);
    if (name === undefined) return undefined;
    const target = projectRenameTarget(documents, name);
    await withProgress(t("Importing project…", "מייבא פרויקט…"), async progress => {
      let last = 0;
      await (localArchive ? unpackProjectArchive : unpackProject)(file, target, {
        tagRecovery: tagRecovery(downloadedSha256),
        logEntry: { title: t("Project received", "התקבל פרויקט"), lines: logLines },
        progress: done => { const percent = manifest.bytes ? Math.min(100, Math.floor(done.bytes / manifest.bytes * 100)) : 100; progress.report({ increment: percent - last, message: `${done.files}/${manifest.files}` }); last = percent; },
      });
    });
    options.refreshProjects?.();
    return name;
  };

  const run = async (action: () => Promise<void>) => {
    if (busy) { void vscode.window.showInformationMessage(t("Another project transfer is in progress.", "העברת פרויקט אחרת כבר מתבצעת.")); return; }
    busy = true;
    try { await action(); }
    catch (error) { if (!(error instanceof TransferPackageError && error.code === "transfer_import_cancelled")) fail(error); }
    finally { busy = false; }
  };

  const exportProject = (argument?: unknown) => run(async () => {
    if (desktop && argument !== undefined) throw new TransferPackageError("transfer_local_project", "Only the open project is available.");
    const local = desktop ? await authorizedLocalProject() : undefined;
    const name = local ? path.basename(local.root) : await chooseProject(argument, t("Export project to file", "ייצוא פרויקט לקובץ"));
    if (!name || !local && !documents) return;
    const root = local ? local.root : path.join(documents!, name);
    await checkBlockers(root);
    const checkLocal = async () => {
      const current = await authorizedLocalProject();
      if (current.root !== local?.root || current.id !== local.id || current.owner !== local.owner)
        throw new TransferPackageError("transfer_project_changed", "The project or account changed.");
    };
    const destination = await vscode.window.showSaveDialog({
      title: local ? t("Save a private project backup including tags and notes", "שמירת גיבוי פרטי של הפרויקט כולל תיוגים והערות")
        : t("Save project package", "שמירת חבילת הפרויקט"),
      defaultUri: vscode.Uri.file(path.join(path.dirname(root), name + packageSuffix)),
      filters: { [t("EditorLM project package", "חבילת פרויקט EditorLM")]: ["zip"] },
    });
    if (!destination || destination.scheme !== "file") return;
    const file = destination.fsPath;
    if (local && (!/\.zip$/i.test(file) || destination.authority))
      throw new TransferPackageError("transfer_target_invalid", "Choose a local ZIP file.");
    if (local) await checkLocal();
    const estimate = await estimateProjectSize(root);
    const title = local ? t("Saving and verifying backup…", "שומר ומאמת את הגיבוי…") : t("Exporting project…", "מייצא פרויקט…");
    await withProgress(title, async (progress, cancellation) => {
      let last = 0;
      const cancelled = () => {
        if (cancellation.isCancellationRequested) throw new TransferPackageError("transfer_import_cancelled", "Cancelled.");
      };
      await packProject(root, file, {
        projectName: name, editorlmVersion: options.editorlmVersion,
        beforePublish: local ? async () => { cancelled(); await checkLocal(); cancelled(); } : undefined,
        progress: done => {
          cancelled();
          if (local) {
            progress.report({message:done.files === estimate.files
              ? t("Verifying archive contents…", "מאמת את תוכן הגיבוי…")
              : done.files + "/" + estimate.files});
            return;
          }
          const percent = estimate.bytes ? Math.min(100, Math.floor(done.bytes / estimate.bytes * 100)) : 100;
          progress.report({ increment: percent - last, message: `${done.files}/${estimate.files}` }); last = percent;
        },
      });
    });
    void vscode.window.showInformationMessage(local
      ? t("Verified local backup saved in " + file + ". Current tags and notes are private. Automatic tag backups and undo history are excluded.",
        "גיבוי מקומי מאומת נשמר ב־\u2068" + file + "\u2069. התיוגים וההערות אישיים. גיבויי התיוג האוטומטיים והיסטוריית הביטול נשארו בפרויקט.")
      : t("Project package saved in " + file + ". " + tagPrivacy(), "חבילת הפרויקט נשמרה ב־" + file + ". " + tagPrivacy()));
  });

  const importProject = () => run(async () => {
    if (!documents && !desktop) return;
    const picked = await vscode.window.showOpenDialog({
      title: t("Choose a project ZIP", "בחירת ZIP של פרויקט"), canSelectMany: false, defaultUri: documents ? vscode.Uri.file(documents) : undefined,
      filters: { [t("EditorLM project package", "חבילת פרויקט EditorLM")]: ["zip"] },
    });
    const file = picked?.[0];
    if (!file || file.scheme !== "file") return;
    const manifest = await readProjectArchive(file.fsPath);
    if (desktop && !documents) {
      const [parent] = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
        title: t("Choose where to keep this project", "בחירת תיקייה לשמירת הפרויקט") }) ?? [];
      if (!parent || parent.scheme !== "file") return;
      const target = projectRenameTarget(parent.fsPath, manifest.projectName);
      await withProgress(t("Importing project…", "מייבא פרויקט…"), async progress => {
        await unpackProjectArchive(file.fsPath, target, {
          tagRecovery: tagRecovery(),
          logEntry: { title: "Project imported", lines: ["Imported using the local EditorLM desktop app."] },
          progress: done => progress.report({ message: `${done.files}/${manifest.files}` }) });
      });
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(target), { forceNewWindow: true });
      return;
    }
    const name = await importPackage(file.fsPath, manifest, [
      manifest.format === "editorlm-folder-zip"
        ? `Done: imported a project folder ZIP (${path.basename(file.fsPath)}); source and processing records were preserved without a schema upgrade. ZIP checks and index integrity were checked; no sender manifest was present.`
        : `Done: imported from package file (${path.basename(file.fsPath)}), created ${manifest.createdAt} by EditorLM ${manifest.editorlmVersion}; index and processing state were transferred as-is.`,
      "Decisions/approvals: import requested by the user.", "Exceptions or open gaps: managed skills and tools are restored by this installation.", "Next: ask the agent how to continue.",
    ], true);
    if (name) offerOpen(name);
  });

  const shareProject = (argument?: unknown) => run(async () => {
    if (!documents) return;
    const name = await chooseProject(argument, t("Send project to another user", "שליחת פרויקט למשתמש אחר"));
    if (!name) return;
    const root = path.join(documents, name);
    await checkBlockers(root);
    const limits = await client.limits();
    const estimate = await estimateProjectSize(root);
    if (estimate.bytes > limits.maxBytes) throw new TransferRequestError("transfer_too_large");
    const ownEmail = (await account.getSignedInEmail())?.toLowerCase();
    const recipient = await vscode.window.showInputBox({
      title: t("Recipient", "נמען"), prompt: t("Email of the EditorLM account that should receive a copy of this project.", "המייל של חשבון EditorLM שיקבל עותק של הפרויקט."),
      validateInput: value => !emailPattern.test(value.trim()) ? t("Enter a valid email address.", "הזן כתובת מייל תקינה.")
        : value.trim().toLowerCase() === ownEmail ? t("Choose another account as the recipient.", "בחר חשבון אחר כנמען.") : undefined,
    });
    if (!recipient) return;
    const message = await vscode.window.showInputBox({ title: t("Message (optional)", "הודעה (אופציונלי)"), prompt: t("Shown to the recipient with the transfer.", "תוצג לנמען יחד עם המשלוח."), validateInput: value => value.length > 500 ? t("Keep the message under 500 characters.", "הגבל את ההודעה ל־500 תווים.") : undefined });
    if (message === undefined) return;
    const confirm = t("Send copy", "שלח עותק");
    const accepted = await vscode.window.showWarningMessage(
      t(`Send a copy of “${name}” (${formatBytes(estimate.bytes)}) to ${recipient.trim()}?`, `לשלוח עותק של ״${name}״ (${formatBytes(estimate.bytes)}) אל ${recipient.trim()}?`),
      { modal: true, detail: t(`The copy includes all sources, drafts and the index. The recipient may use it freely. It is deleted from the transfer storage after pickup, or after ${limits.expiryDays} days. ${tagPrivacy()}`,
        `העותק יכלול את כל המקורות, הטיוטות והאינדקס. הנמען יוכל לעשות בו כרצונו. העותק נמחק מאחסון ההעברה אחרי הקבלה, או אחרי ${limits.expiryDays} ימים. ${tagPrivacy()}`) }, confirm);
    if (accepted !== confirm) return;
    const file = await scratchFile();
    try {
      const manifest = await withProgress(t("Packing project…", "אורז פרויקט…"), async progress => {
        let last = 0;
        return packProject(root, file, { projectName: name, editorlmVersion: options.editorlmVersion, progress: done => {
          const percent = estimate.bytes ? Math.min(100, Math.floor(done.bytes / estimate.bytes * 100)) : 100;
          progress.report({ increment: percent - last, message: `${done.files}/${estimate.files}` }); last = percent;
        } });
      });
      const size = (await fs.stat(file)).size;
      if (size > limits.maxBytes) throw new TransferRequestError("transfer_too_large");
      const created = await client.create({ projectName: name, bytes: size, recipientEmail: recipient.trim().toLowerCase(), ...(message.trim() ? { message: message.trim() } : {}) });
      try {
        await withProgress(t("Uploading project…", "מעלה פרויקט…"), async (progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => controller.abort());
          let last = 0;
          await uploadBlob(created.upload.url, file, size, {
            signal: controller.signal, blockBytes: created.upload.blockSizeBytes,
            renewUrl: async () => (await client.uploadLink(created.transfer.id)).url,
            progress: sent => { const percent = Math.floor(sent / size * 100); progress.report({ increment: percent - last, message: formatBytes(sent) }); last = percent; },
          });
        });
        await client.complete(created.transfer.id, size, await fileSha256(file));
      } catch (error) {
        await client.cancel(created.transfer.id).catch(() => undefined);
        throw error;
      }
      void vscode.window.showInformationMessage(t(`Project “${name}” was sent to ${recipient.trim()} (${manifest.files} files, ${formatBytes(size)}). It stays available for ${limits.expiryDays} days.`,
        `הפרויקט ״${name}״ נשלח אל ${recipient.trim()} (${manifest.files} קבצים, ${formatBytes(size)}). הוא זמין לקבלה במשך ${limits.expiryDays} ימים.`));
    } finally {
      await fs.rm(file, { force: true });
    }
  });

  const receiveProject = () => run(async () => {
    if (!documents) return;
    const inbox = await client.inbox();
    pending = inbox.length;
    changed.fire(pending);
    if (!inbox.length) { void vscode.window.showInformationMessage(t("No project transfers are waiting for you.", "אין משלוחי פרויקט שממתינים לך.")); return; }
    const pick = await vscode.window.showQuickPick(inbox.map(item => ({
      label: item.projectName, description: `${item.senderEmail ?? ""} · ${formatBytes(item.bytes)}`,
      detail: [item.message, item.expiresAt ? t(`Available until ${new Date(item.expiresAt).toLocaleDateString()}`, `זמין עד ${new Date(item.expiresAt).toLocaleDateString("he-IL")}`) : ""].filter(Boolean).join(" · "),
      item,
    })), { title: t("Receive a project", "קבלת פרויקט") });
    if (!pick) return;
    const transfer: TransferRecordView = pick.item;
    const file = await scratchFile();
    try {
      const link = await client.download(transfer.id);
      if (!link.transfer.contentSha256) throw new TransferRequestError("transfer_response_invalid");
      await withProgress(t("Downloading project…", "מוריד פרויקט…"), async (progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        let last = 0;
        await downloadBlob(link.download.url, file, { bytes: link.transfer.bytes, sha256: link.transfer.contentSha256! }, {
          signal: controller.signal, renewUrl: async () => (await client.download(transfer.id)).download.url,
          progress: received => { const percent = Math.floor(received / Math.max(1, link.transfer.bytes) * 100); progress.report({ increment: percent - last, message: formatBytes(received) }); last = percent; },
        });
      });
      const manifest = await readTransferManifest(file);
      const name = await importPackage(file, manifest, [
        `Done: received from ${transfer.senderEmail ?? "another EditorLM account"} (package created ${manifest.createdAt} by EditorLM ${manifest.editorlmVersion}); index and processing state were transferred as-is.`,
        "Decisions/approvals: the recipient accepted the transfer.", "Exceptions or open gaps: managed skills and tools are restored by this installation.", "Next: ask the agent how to continue.",
      ], false, link.transfer.contentSha256);
      if (!name) return;
      try { await client.accept(transfer.id); }
      catch {
        void vscode.window.showWarningMessage(t(`Project “${name}” was imported, but receipt confirmation failed. Do not import it again; cancel the transfer in My Account to remove the stored copy.`,
          `הפרויקט ״${name}״ יובא, אך אישור הקבלה נכשל. אל תייבא שוב; בטל את המשלוח בחשבון שלי כדי למחוק את העותק המאוחסן.`));
      }
      await refreshInbox();
      offerOpen(name);
    } finally {
      await fs.rm(file, { force: true });
    }
  });

  const refreshInbox = async () => {
    if (disposed || !documents) return;
    try {
      const count = (await client.inbox()).length;
      if (count !== pending) { pending = count; changed.fire(pending); }
    } catch { /* Signed-out or unavailable: keep the last known count. */ }
  };

  const register = (id: string, handler: (argument?: unknown) => Promise<void>) => {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler), vscode.commands.registerCommand(`${id}He`, handler));
  };
  register("editorlm.project.export", exportProject);
  register("editorlm.project.import", () => importProject());
  void vscode.commands.executeCommand("setContext", "editorlm.desktopImport", desktop);
  register("editorlm.project.share", shareProject);
  register("editorlm.project.receive", () => receiveProject());
  void vscode.commands.executeCommand("setContext", "editorlm.projectTransfer", Boolean(documents));

  let timer: NodeJS.Timeout | undefined;
  if (documents) {
    const interval = options.pollIntervalMs ?? 10 * 60_000;
    timer = setInterval(() => void refreshInbox(), interval);
    setTimeout(() => void refreshInbox(), 5_000).unref?.();
  }
  const registration: TransferRegistration = {
    pendingCount: () => pending,
    onDidChangePending: changed.event,
    refreshInbox,
    dispose: () => { disposed = true; if (timer) clearInterval(timer); changed.dispose(); },
  };
  context.subscriptions.push(registration);
  return registration;
}
