import * as vscode from "vscode";
import { TagEdit, TagError } from "./model.js";
import type { PanelAction } from "./panelContract.js";
import { askNote, compact, tagProperties } from "./picker.js";
import { exportTags, reference, tr } from "./presentation.js";
import { visibleTags, type VerifiedTags } from "./review.js";
import { availableBackups, backupTags, purgePreview, purgeTags, readTags, restoreTags, tagToken, writeTags, type PurgeTarget } from "./store.js";

export const backupNotice = () => tr("התיוגים וההערות נשמרים בפרויקט. מומלץ ליצור גם גיבוי פרויקט נפרד. Git אינו מגבה אותם בדרך כלל.",
  "Tags and notes stay in this project. Keep a separate project backup. Git normally excludes this data.");

export async function confirm(title: string, detail: string, action: string) {
  return action === await vscode.window.showWarningMessage(title, { modal: true, detail }, action);
}

async function backups(root: string, guard: () => void, cancellation: vscode.CancellationToken, restore = false) {
  const choices = availableBackups(root);
  let token: string | undefined;
  try { token = readTags(root, "editor").token; }
  catch (error) { if (!(error instanceof TagError) || error.code !== "recovery_required") throw error; }
  if (!restore) {
    const options = [
      { label: tr("גיבוי הפרויקט לקובץ…", "Back up the project to a file…"), action: "project" },
      ...(token ? [{ label: tr("גבה את התיוגים בתיקיית הפרויקט", "Back up tags in this project folder"), action: "tags" }] : []),
      ...(choices.length ? [{ label: tr("שחזור מגיבוי תיוגים…", "Restore a tag backup…"), action: "restore" }] : []),
    ];
    const answer = await vscode.window.showQuickPick(options, { title: tr("גיבוי ושחזור", "Backup and recovery"), placeHolder: backupNotice() }, cancellation);
    if (!answer) return false;
    guard();
    if (answer.action === "project") {
      await vscode.commands.executeCommand("editorlm.project.export");
      return true;
    }
    if (answer.action === "tags" && token) {
      await backupTags(root, token);
      void vscode.window.showInformationMessage(tr("נשמר גיבוי תיוגים בתיקיית הפרויקט.", "Tag backup saved in the project folder."));
      return true;
    }
  }
  if (!choices.length) {
    void vscode.window.showWarningMessage(tr("לא נמצא גיבוי תיוגים תקין בתיקיית הפרויקט.", "No verified tag backup was found in this project."));
    return false;
  }
  const picked = await vscode.window.showQuickPick(choices.map(c => ({
    label: new Date(c.created).toLocaleString(), detail: Math.ceil(c.size / 1024) + " KiB", backup: c,
  })), { title: tr("בחרו את מועד הגיבוי לשחזור", "Choose a backup to restore") }, cancellation);
  if (!picked || cancellation.isCancellationRequested || !await confirm(tr("לשחזר את התיוגים מהגיבוי?", "Restore tags from this backup?"),
    picked.label + "\n" + tr("התוכן הנוכחי יישמר בנפרד. לאחר השחזור היסטוריית הביטול תהיה ריקה.",
      "The current data will be preserved separately. Restored tags will have an empty undo history."), tr("שחזור", "Restore"))) return false;
  guard();
  const preserved = await restoreTags(root, picked.backup.name, token);
  void vscode.window.showInformationMessage(tr("התיוגים שוחזרו. העותק הקודם נשמר בתיקייה ", "Tags restored. The previous copy was preserved in ") + preserved);
  return true;
}

export async function utility(action: PanelAction, root: string, guard: () => void, cancellation: vscode.CancellationToken) {
  if (action.type === "restore" || action.type === "backups") return backups(root, guard, cancellation, action.type === "restore");
  if (action.type === "help") {
    const save = tr("גיבוי ושחזור", "Backup and recovery");
    const result = await vscode.window.showInformationMessage(tr("תיוג מסמכים וקטעים", "Tag documents and passages"), {
      modal: true,
      detail: tr("בסייר הקבצים בחרו מסמך ופתחו אותו לתיוג. סמנו מילים, בחרו ״תייג קטע״ והקלידו את תחילת שם התגית. אפשר גם לתייג מסמכים שלמים. בסייר התגיות בחרו תגית כדי לחזור לקטעים. שינויים בנוסח דורשים בדיקה. עבדו במחשב אחד בכל פעם.",
        "In Explorer choose Open for Tagging. Select words, choose Tag Passage and type the beginning of a tag. You can also tag whole files. Select a tag in Tags to revisit passages. Check changed wording before accepting it. Edit on one computer at a time.")
        + "\n\n" + backupNotice(),
    }, save);
    if (result === save) { guard(); return backups(root, guard, cancellation); }
    return true;
  }
  return undefined;
}

async function erase(root: string, state: VerifiedTags, target: PurgeTarget, guard: () => void) {
  const visible = visibleTags(state);
  const label = "all" in target ? tr("כל התיוגים בפרויקט", "All project tags") : "document" in target
    ? visible.documents.get(target.document)?.path : visible.passages.get(target.passage)?.anchor.text;
  if (!label) throw new TagError("changed");
  const plan = purgePreview(root, target);
  if (plan.token !== state.data.token) throw new TagError("changed");
  const scope = "all" in target && visible !== state.data
    ? tr("כל הרשומות בפרויקט זה, כולל רשומות עבר שאינן מוצגות, כל היסטוריית הביטול ו־",
      "Every record in this project, including hidden past records, all undo history and ")
    : plan.records + tr(" רשומות, ", " records, ") + plan.history + tr(" פעולות ביטול, ", " undo entries, ");
  const detail = compact(label) + "\n" + scope +
    plan.backups.length + tr(" גיבויים. השינוי סופי. קובצי המקור, קובצי ייצוא, עותקי שחזור מבודדים והיסטוריית סנכרון יישארו.",
      " backups. This cannot be undone. Original files, exports, isolated recovery copies and sync history remain.");
  if (!await confirm(tr("למחוק לצמיתות גם מעותקי התיוג?", "Permanently erase from tag storage and its backups?"),
    detail, tr("מחיקה לצמיתות", "Erase permanently"))) return false;
  if (!("all" in target)) await state.files.validate();
  guard();
  const result = await purgeTags(root, target, plan);
  if (result.retained.length) void vscode.window.showWarningMessage(tr(
    "המחיקה לא הושלמה. גיבויים או קבצים זמניים עלולים להכיל תגיות והערות. בדקו אותם לפני שיתוף הפרויקט.",
    "Erasure incomplete. Backups or temporary files may contain tags and notes. Check them before sharing the project.")
    + " " + result.retained.join(", "));
  return true;
}

export async function manage(root: string, action: PanelAction, state: VerifiedTags, guard: () => void,
    cancellation: vscode.CancellationToken) {
  const { data } = state;
  if ("id" in action) {
    await state.files.validate();
    guard();
    if (tagToken(root) !== data.token) throw new TagError("changed");
  }
  if (action.type === "purgeProject") return erase(root, state, { all: true }, guard);
  if (action.type === "purgePassage") return erase(root, state, { passage: action.id }, guard);
  if (action.type === "purgeDocument") return erase(root, state, { document: action.id }, guard);
  if (action.type === "undo" || action.type === "redo") {
    await writeTags(root, data.token, action.type, { validate: async () => guard() });
    return true;
  }
  if (action.type === "export") {
    if (!await confirm(tr("לייצא את כל התיוגים לקובץ JSON בתיקיית העבודה?", "Export all project tags to a JSON file in work?"),
      tr("הקובץ יכלול גם ציטוטים רגישים, הערות פרטיות וקטעים לבדיקה, גם אם סוננו מהתצוגה.",
        "The file includes sensitive excerpts, private notes and passages awaiting review, even when filtered out."),
      tr("ייצוא קובץ", "Export file"))) return false;
    guard();
    const file = await exportTags(root, state);
    void vscode.window.showInformationMessage(tr("התיוגים יוצאו לקובץ ", "Tags exported to ") + file);
    return true;
  }
  if (!("id" in action)) throw new TagError("invalid");
  const edit = new TagEdit(data);
  const visible = visibleTags(state);
  const tag = data.tags.get(action.id), item = visible.passages.get(action.id);
  let bulk = false;
  if (action.type === "editTag" || action.type === "deleteTag") {
    if (!tag) throw new TagError("changed");
    if (action.type === "editTag") {
      const next = await tagProperties(tag, cancellation);
      if (!next) return false;
      edit.editTag(next.name, next.color, next.definition, tag.id);
    } else {
      // Do not remove unseen assignments when confirming a count based on visible rows.
      let count = 0;
      for (const table of ["documents", "passages"] as const) for (const row of data[table].values()) {
        if (!row.links.some(link => link.tagId === tag.id)) continue;
        if (!visible[table].has(row.id)) throw new TagError("outside_project");
        count++;
      }
      if (!await confirm(tr("למחוק את התגית ", "Delete tag ") + compact(tag.name) + "?",
        count + tr(" שיוכים יוסרו. הקטעים, ההערות ויתר התגיות יישמרו.", " links will be removed. Passages, notes and other tags remain."),
        tr("מחק תגית", "Delete tag"))) return false;
      edit.deleteTag(tag.id);
      bulk = true;
    }
  } else {
    if (!item) throw new TagError("changed");
    if (action.type === "copy") {
      const a = state.active.get(item.id);
      if (!a) throw new TagError("changed");
      await vscode.env.clipboard.writeText(reference(a, data.documents.get(item.documentId)!.path));
      return true;
    }
    if (action.type === "note") {
      const text = await askNote(cancellation, item.note?.text);
      if (text === undefined) return false;
      edit.memo(item.id, text);
    } else if (action.type === "deletePassage") {
      if (!await confirm(tr("להסיר את הקטע השמור וההערה שלו?", "Remove this saved passage and its note?"),
        compact(item.anchor.text), tr("הסר קטע", "Remove"))) return false;
      edit.data.passages.delete(item.id);
    } else if (action.type === "approve") {
      const candidate = state.candidates.get(item.id);
      if (!candidate) throw new TagError("changed");
      edit.passage(item.documentId, candidate, item.id);
    } else throw new TagError("invalid");
  }
  guard();
  const token = await writeTags(root, data.token, edit.changes(), { bulk, validate: async () => { await state.files.validate(); guard(); }, confirm: state.files.confirm });
  return token !== data.token;
}
