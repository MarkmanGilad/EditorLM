import * as fs from "node:fs/promises";
import * as vscode from "vscode";
import { capture, checkGroup, planDocuments, planGroup, prepareDocuments, saveCapture, saveDocuments, type Selection } from "./actions.js";
import { backupNotice, confirm } from "./admin.js";
import { listTargets, type TagFiles } from "./files.js";
import { isMediaSourcePath } from "../shared/sourceFormats.js";
import { sourceOfTranscriptPath } from "../transcription/visibleTranscript.js";
import type { TagEditorState } from "./editorState.js";
import { documentFor, pathKey, TagEdit, TagError, type TagChoice, type TargetType } from "./model.js";
import type { PanelFocus } from "./panelContract.js";
import { compact, groupSummary, pickTags } from "./picker.js";
import { caveat, locationOf, tr } from "./presentation.js";
import type { VerifiedTags } from "./review.js";
import { writeTags } from "./store.js";
import { localPath } from "./textEditors.js";

interface AssignmentHost {
  readonly promptToken: vscode.CancellationToken;
  rows: TagEditorState;
  guard(): void;
  refresh(files?: TagFiles): void;
  show(focus?: PanelFocus): Promise<void>;
  checked(token: string): Promise<VerifiedTags>;
  warn(error: unknown): void;
}

export class TagAssignments {
  recent?: string;
  private batch?: { before: string; saved: string };

  // The panel's contextual Undo belongs to the specific operation that changed
  // the store. The underlying database token never needs to enter the webview.
  undoBatchFor(current: string) {
    return this.batch?.saved === current ? this.batch.before : undefined;
  }
  reselect?: { passage: string; document: string; token: string };

  constructor(private root: string, private host: AssignmentHost) {}

  private async verifying<T>(paths: string | string[], check: () => Promise<T>) {
    const sources = Array.isArray(paths) ? paths : [paths];
    if (!sources.some(source => isMediaSourcePath(sourceOfTranscriptPath(source) ?? source))) return check();
    const status = vscode.window.setStatusBarMessage("$(sync~spin) " + tr("מאמת מקור…", "Verifying source…"));
    try { return await check(); } finally { status.dispose(); }
  }

  private saved(before: string, token: string, focus: PanelFocus, message = tr("התיוג נשמר.", "Tag saved."), files?: TagFiles) {
    this.host.guard();
    if (before === token) {
      void vscode.window.showInformationMessage(tr("הבחירה כבר נשמרה. לא נוצרו כפילויות.", "Already saved. No duplicate links were added."));
      return false;
    }
    this.host.refresh(files);
    const show = tr("הצג", "Show"), undo = tr("ביטול תיוג", "Undo");
    void Promise.resolve(vscode.window.showInformationMessage(message + (before ? "" : " " + backupNotice()), show, undo))
      .then(async action => {
        this.host.guard();
        if (action === show) await this.host.show(focus);
        if (action === undo) {
          await writeTags(this.root, token, "undo", { validate: async () => this.host.guard() });
          this.host.refresh();
        }
      }).catch(error => this.host.warn(error));
    return true;
  }

  async passage(selection: Selection, guard: () => void, quick = false) {
    this.host.guard();
    guard();
    const pending = await this.verifying(selection.source, () => capture(this.root, selection, this.host.rows));
    const { data, anchor, existing } = pending;
    const location = locationOf(anchor);
    const detail = [location, caveat(anchor, pending.identity.path)].filter(Boolean).join(" · ");
    const title = compact(pending.identity.path, 70) + " · " + compact(detail);
    const replace = this.reselect;
    this.reselect = undefined;
    this.host.guard();
    guard();
    let tags: TagChoice[] = [], memo: string | undefined, highlightOnly: true | undefined;
    if (replace) {
      const old = data.passages.get(replace.passage);
      if (!old || replace.document !== documentFor(data, pending.identity)?.id || replace.token !== data.token || quick)
        throw new TagError("changed");
      if (!await confirm(tr("להעביר את התגיות וההערה לקטע שסומן?", "Move the tags and note to this selection?"),
        [detail, tr("הקטע הקודם", "Previous passage"), compact(old.anchor.text, 500),
        tr("הקטע שסומן", "New selection"), compact(anchor.text, 500)].join("\n"), tr("אישור השיוך", "Reassign"))) return false;
    } else if (quick) {
      if (!this.recent || !data.tags.has(this.recent)) throw new TagError("changed");
      tags = [{ id: this.recent }];
    } else {
      const result = await pickTags(data, { cancellation: this.host.promptToken, title, allowNote: true, preview: anchor.text,
        currentMemo: existing ? data.passages.get(existing)?.note?.text : undefined });
      if (!result) return false;
      ({ tags, memo, highlightOnly } = result);
    }
    if (!replace && anchor.parts.filter(p => p.segment).length > 1 &&
      !await confirm(tr("לשמור את הקטע מכל המקטעים שנבחרו?", "Save across these transcript segments?"),
        location, tr("שמירה", "Save"))) return false;
    const ensure = () => { this.host.guard(); guard(); };
    ensure();
    const result = await this.verifying(selection.source, () => saveCapture(this.root, pending,
      { tags, memo, highlightOnly, reselect: replace?.passage, guard: ensure }, this.host.rows));
    this.recent = result.tags.length === 1 ? result.tags[0] : undefined;
    return this.saved(data.token, result.token, { passageId: result.id },
      highlightOnly ? tr("ההדגשה נשמרה.", "Highlight saved.") :
      memo !== undefined ? tr("הקטע וההערה עודכנו.", "Passage and note updated.") : undefined, result.files);
  }

  async group(view: VerifiedTags, table: TargetType, ids: string[], remove: boolean) {
    checkGroup(view, ids, table);
    const eligible = remove ? new Set(ids.flatMap(id => view.data[table].get(id)!.links.map(link => link.tagId))) : undefined;
    if (eligible?.size === 0) {
      void vscode.window.showInformationMessage(tr("אין שיוכים להסרה.", "There are no tag assignments to remove."));
      return false;
    }
    const plan = (choices: TagChoice[]) => planGroup(new TagEdit(view.data), table, ids, choices, remove);
    const target = ids.length === 1
      ? table === "passages" ? tr("קטע אחד", "1 passage") : tr("מסמך אחד", "1 document")
      : ids.length + (table === "passages" ? tr(" קטעים", " passages") : tr(" מסמכים", " documents"));
    const choice = await pickTags(view.data, {
      cancellation: this.host.promptToken, title: (remove ? tr("הסרת תגיות", "Remove tags") : tr("הוספת תגיות", "Assign tags")) + " · " + target,
      multi: true, remove, eligible, summarize: selected => groupSummary(plan(selected), remove),
    });
    if (!choice) return false;
    this.host.guard();
    const paths = [...view.loaded.values()].map(doc => doc.identity.path);
    const fresh = await this.verifying(paths, () => this.host.checked(view.fingerprint));
    checkGroup(fresh, ids, table);
    const batch = plan(choice.tags);
    const token = await writeTags(this.root, view.data.token, batch.edit.changes(), {
      bulk: ids.length > 1, validate: async () => { await fresh.files.validate(); this.host.guard(); }, confirm: fresh.files.confirm,
    });
    this.host.rows.saved(batch.edit.data, token);
    if (token !== view.data.token) this.batch = { before: view.fingerprint, saved: token };
    return this.saved(view.data.token, token, table === "documents" ? { documentIds: ids } : { passageIds: ids }, groupSummary(batch, remove), fresh.files);
  }

  async documents(selected: string[]) {
    this.host.guard();
    const batch = await this.verifying(selected, () => prepareDocuments(this.root, selected));
    const single = batch.identities.length === 1;
    this.host.guard();
    const choice = await pickTags(batch.data, {
      cancellation: this.host.promptToken, title: single ? tr("תיוג מסמך שלם · ", "Tag whole document · ") + compact(batch.identities[0]!.path)
        : batch.identities.length + tr(" מסמכים", " documents"),
      multi: !single,
      summarize: tags => groupSummary(planDocuments(batch, tags)),
    });
    if (!choice) return false;
    this.host.guard();
    const group = planDocuments(batch, choice.tags);
    const { token, files } = await this.verifying(selected, () => saveDocuments(this.root, batch, group, () => this.host.guard()));
    this.host.rows.saved(group.edit.data, token);
    return this.saved(batch.data.token, token, { documentIds: group.ids }, groupSummary(group), files);
  }

  async explorer(uri?: vscode.Uri, selected?: readonly vscode.Uri[]) {
    const items = selected?.length ? selected : uri ? [uri] : [];
    const files: string[] = [], folders: string[] = [];
    for (const item of items) {
      const name = localPath(this.root, item);
      const info = await fs.lstat(item.fsPath);
      if (info.isDirectory()) folders.push(name);
      else if (info.isFile()) files.push(name);
      else throw new TagError("outside_project");
    }
    this.host.guard();
    if (files.length && !folders.length) return this.documents(files);
    let recursive = true;
    if (folders.length) {
      const option = await vscode.window.showQuickPick([
        { label: tr("קבצים בתיקייה בלבד", "Direct files only"), recursive: false },
        { label: tr("כולל תיקיות משנה", "Include subfolders"), recursive: true },
      ], { title: tr("בחירת מסמכים מהתיקייה", "Choose documents from the folder") }, this.host.promptToken);
      if (!option) return false;
      recursive = option.recursive;
    }
    this.host.guard();
    const targets = await listTargets(this.root, folders.length ? folders : [""], recursive, files);
    this.host.guard();
    if (!targets.length) {
      void vscode.window.showInformationMessage(tr("אין מסמכים מתאימים בתיקייה.", "No eligible documents in this folder."));
      return false;
    }
    const picked = await vscode.window.showQuickPick(targets.map(file => ({ label: compact(file, 240), file,
      picked: files.some(f => pathKey(f) === pathKey(file)) })), {
      canPickMany: true, title: tr("בחירת מסמכים שלמים לתיוג", "Choose whole documents to tag"),
      placeHolder: tr("בחרו קבצים ואשרו כדי לבחור תגיות", "Select files and confirm to choose tags"),
    }, this.host.promptToken);
    return picked?.length ? this.documents(picked.map(p => p.file)) : false;
  }
}
