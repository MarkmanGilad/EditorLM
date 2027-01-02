import * as vscode from "vscode";
import { tagAdminText } from "./tagAdminMessages.js";
import { TagEdit, TagError } from "./model.js";
import type { PanelAction } from "./panelContract.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";
import { askNote, tagLabel, tagPathLabel, tagProperties } from "./picker.js";
import { tagDisplayPath } from "./tagMessages.js";
import { exportTags, reference } from "./presentation.js";
import { visibleTags, type VerifiedTags } from "./review.js";
import { availableBackups, backupTags, purgePreview, purgeTags, readTags, restoreTags, tagToken, writeTags, type PurgeTarget } from "./store.js";

export const backupNotice = () => tagAdminText("backupNotice");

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
      { label: tagAdminText("backupProject"), action: "project" },
      ...(token ? [{ label: tagAdminText("backupTags"), action: "tags" }] : []),
      ...(choices.length ? [{ label: tagAdminText("restoreTags"), action: "restore" }] : []),
    ];
    const answer = await vscode.window.showQuickPick(options, { title: tagAdminText("backupAndRecovery"), placeHolder: backupNotice() }, cancellation);
    if (!answer) return false;
    guard();
    if (answer.action === "project") {
      await vscode.commands.executeCommand("editorlm.project.export");
      return true;
    }
    if (answer.action === "tags" && token) {
      await backupTags(root, token);
      void vscode.window.showInformationMessage(tagAdminText("backupSaved"));
      return true;
    }
  }
  if (!choices.length) {
    void vscode.window.showWarningMessage(tagAdminText("noBackup"));
    return false;
  }
  const locale = getInterfaceLocale();
  const picked = await vscode.window.showQuickPick(choices.map(c => ({
    label: new Date(c.created).toLocaleString(locale), detail: Math.ceil(c.size / 1024).toLocaleString(locale) + " KiB", backup: c,
  })), { title: tagAdminText("chooseBackup") }, cancellation);
  if (!picked || cancellation.isCancellationRequested || !await confirm(tagAdminText("confirmRestore"),
    picked.label + "\n" + tagAdminText("restoreDetail"), tagAdminText("restore"))) return false;
  guard();
  const preserved = await restoreTags(root, picked.backup.name, token);
  void vscode.window.showInformationMessage(tagAdminText("restored", { path: tagDisplayPath(preserved) }));
  return true;
}

export async function utility(action: PanelAction, root: string, guard: () => void, cancellation: vscode.CancellationToken) {
  if (action.type === "restore" || action.type === "backups") return backups(root, guard, cancellation, action.type === "restore");
  if (action.type === "help") {
    const save = tagAdminText("backupAndRecovery");
    const result = await vscode.window.showInformationMessage(tagAdminText("helpTitle"), {
      modal: true,
      detail: tagAdminText("help")
        + "\n\n" + backupNotice(),
    }, save);
    if (result === save) { guard(); return backups(root, guard, cancellation); }
    return true;
  }
  return undefined;
}

async function erase(root: string, state: VerifiedTags, target: PurgeTarget, guard: () => void) {
  const visible = visibleTags(state);
  const label = "all" in target ? tagAdminText("allTags") : "document" in target
    ? visible.documents.get(target.document)?.path : visible.passages.get(target.passage)?.anchor.text;
  if (!label) throw new TagError("changed");
  const plan = purgePreview(root, target);
  if (plan.token !== state.data.token) throw new TagError("changed");
  const number = (value: number) => value.toLocaleString(getInterfaceLocale());
  const scope = "all" in target && visible !== state.data
    ? tagAdminText("purgeAll")
    : tagAdminText("purgeCounts", { records: number(plan.records), undo: number(plan.history) });
  const detail = ["document" in target ? tagPathLabel(label) : tagLabel(label), scope,
    tagAdminText("purgeBackups", { backups: number(plan.backups.length) })].join("\n");
  if (!await confirm(tagAdminText("confirmErase"),
    detail, tagAdminText("erase"))) return false;
  if (!("all" in target)) await state.files.validate();
  guard();
  const result = await purgeTags(root, target, plan);
  if (result.retained.length) void vscode.window.showWarningMessage(tagAdminText("incomplete")
    + " " + result.retained.map(tagDisplayPath).join(", "));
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
    if (!await confirm(tagAdminText("confirmExport"),
      tagAdminText("exportDetail"),
      tagAdminText("exportFile"))) return false;
    guard();
    const file = await exportTags(root, state);
    void vscode.window.showInformationMessage(tagAdminText("exported", { path: tagDisplayPath(file) }));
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
      if (!await confirm(tagAdminText("confirmDeleteTag", { name: tagLabel(tag.name) }),
        tagAdminText("deleteTagDetail", { count: count.toLocaleString(getInterfaceLocale()) }),
        tagAdminText("deleteTag"))) return false;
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
      if (!await confirm(tagAdminText("confirmDeletePassage"),
        tagLabel(item.anchor.text), tagAdminText("remove"))) return false;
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
