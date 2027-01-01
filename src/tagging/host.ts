import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";
import { nestedRootFromMarker } from "../shared/projectBoundary.js";
import { manage, utility } from "./admin.js";
import { TagAssignments } from "./assignments.js";
import { TagEditorState } from "./editorState.js";
import type { TagFiles } from "./files.js";
import { pathKey, TagError } from "./model.js";
import { TagNavigation } from "./navigation.js";
import type { PanelAction, PanelFocus, PanelHost, PanelState, TagView } from "./panelContract.js";
import { explanation, panel, tr } from "./presentation.js";
import { moveTags, verifyTags } from "./review.js";
import { maintainTags, pendingTagWrite, tagDatabase, tagToken } from "./store.js";
import { createTagView } from "./tagView.js";
import { activeUri, dirty, localPath, TagTextEditors } from "./textEditors.js";
import { registerTagViewers } from "./viewerBridge.js";
import type { TagViewers } from "./viewerContract.js";

export class ProjectTags implements PanelHost, vscode.Disposable {
  readonly rows: TagEditorState;
  private readonly scopeId = randomUUID();
  private readonly editor: TagTextEditors;
  private readonly prompts = new vscode.CancellationTokenSource();
  get promptToken() { return this.prompts.token; }
  private readonly view: TagView;
  private readonly viewers: TagViewers;
  private readonly assignments: TagAssignments;
  private readonly navigation: TagNavigation;
  private disposed = false;
  private selected = "";
  private painting?: TagFiles;
  private timer?: NodeJS.Timeout;
  private uiTimer?: NodeJS.Timeout;
  private maintenance?: NodeJS.Timeout;
  private maintenanceAt = 0;
  private lastRefresh = 0;
  private changed?: { file: string; uri: vscode.Uri };
  private global = false;
  private databaseEvent = false;

  constructor(context: vscode.ExtensionContext, readonly root: string, private authorized: () => boolean,
      private readonly replaced?: (host: ProjectTags) => void) {
    this.rows = new TagEditorState(root);
    this.assignments = new TagAssignments(root, this);
    this.editor = new TagTextEditors(root, {
      available: () => this.available(),
      data: () => this.rows.read(),
      selection: () => this.selection(),
      saved: file => this.invalidate(vscode.Uri.file(file)),
    });
    this.navigation = new TagNavigation(root, this.editor, () => this.viewers, this.guard, this.rows);
    this.view = createTagView(context, this);
    this.viewers = registerTagViewers(context, {
      snapshot: uri => this.navigation.snapshot(uri).catch(() => undefined),
      tag: async (target, isCurrent) => {
        const source = this.editor.source(target.uri);
        const verify = () => {
          this.guard();
          const active = activeUri();
          if (!isCurrent() || !active || pathKey(this.editor.source(active)) !== pathKey(source) || dirty(target.uri.fsPath))
            throw new TagError("changed");
        };
        try { await this.assignments.passage({ ...target, type: "viewer", source }, verify); }
        catch (error) { this.warn(error); }
      },
      openText: async (uri, page) => { await this.navigation.openFile(this.editor.source(uri), true, page); },
      details: id => this.show({ passageId: id }),
    }, getInterfaceLocale);
    this.editor.refresh();
    this.scheduleMaintenance();
  }

  private available() {
    if (this.disposed || !this.authorized()) return false;
    if (this.rows.sameProject()) return true;
    // Retire every callback, viewer and pending action belonging to the old scope.
    // Registration will re-check workspace readiness before creating another host.
    this.dispose();
    this.replaced?.(this);
    return false;
  }

  guard = () => {
    if (this.disposed || !this.available()) throw new TagError("outside_project");
  };

  warn(error: unknown) {
    if (!this.disposed && this.available()) void vscode.window.showWarningMessage(explanation(error));
  }

  // Save transactions already enforce history limits. Run the deeper daily
  // integrity check and backup pruning at idle, waiting at most one minute.
  private scheduleMaintenance() {
    this.lastRefresh = Date.now();
    if (this.maintenance || this.disposed) return;
    this.maintenanceAt = this.lastRefresh + 60000;
    this.maintenance = setTimeout(() => this.maintain(), 5000);
  }

  private async maintain() {
    if (this.disposed) return;
    const now = Date.now();
    const wait = Math.min(this.lastRefresh + 5000, this.maintenanceAt) - now;
    if (wait > 0) {
      this.maintenance = setTimeout(() => this.maintain(), wait);
      return;
    }
    try {
      if (this.available() && tagToken(this.root)) {
        await maintainTags(this.root);
        if (this.disposed) return;
        this.maintenanceAt = Date.now() + 24 * 60 * 60 * 1000;
        this.maintenance = setTimeout(() => this.maintain(), 24 * 60 * 60 * 1000);
        return;
      }
    } catch { /* A failed maintenance pass never resets a user's data. */ }
    this.maintenance = undefined;
  }

  private currentPath() {
    const uri = activeUri();
    try { return uri && this.editor.source(uri); } catch { return; }
  }

  private selection() {
    if (this.disposed) return;
    const path = this.currentPath() ?? "";
    const next = JSON.stringify([path, !!this.assignments.recent && this.editor.hasManualSelection()]);
    if (this.selected === next) return;
    this.selected = next;
    clearTimeout(this.uiTimer);
    this.uiTimer = setTimeout(() => { if (!this.disposed) this.view.refresh(); }, 180);
  }

  refresh(files?: TagFiles) {
    if (this.disposed) return;
    // Share only the verification performed by this save, during this synchronous render dispatch.
    // Every later command, panel request or file event starts a new source check.
    clearTimeout(this.uiTimer);
    this.painting = files;
    try { this.view.refresh(); } finally { this.painting = undefined; }
    this.editor.refresh(undefined, false, files);
    this.viewers.refresh();
    this.scheduleMaintenance();
  }

  invalidate(uri?: vscode.Uri) {
    if (this.disposed) return;
    let file = "";
    if (uri) {
      try { file = localPath(this.root, uri); } catch { return; }
      if (/^\.editorlm(?:\/project-identity\.json)?$/i.test(file) && !this.available()) return;
      if (/^\.editorlm\//i.test(file) && !/^\.editorlm\/(?:state\/source-registry\.json|processed\/|tagging\.sqlite$)/i.test(file)) return;
      if (/^(?:\.git|\.vscode|node_modules)\//i.test(file)) return;
    }
    if (nestedRootFromMarker(file) || /\/\.editorlm[ .]*(?:\/state)?$/i.test(file)) {
      // A new marker changes ownership of siblings, not only the marker itself.
      // Clear old decorations and cancel an in-flight panel render immediately.
      this.editor.refresh(undefined, true);
      this.viewers.refresh();
      this.view.refresh();
      return;
    }
    // Windows also reports a change to the parent when SQLite creates or
    // removes a journal. The same local-write check covers both notifications.
    if (pathKey(file) === pathKey(tagDatabase) || /^\.editorlm$/i.test(file)) {
      this.databaseEvent = true;
      // Background tagging must not postpone an already scheduled source refresh.
      if (this.timer && (this.changed || this.global)) return;
    } else if (!uri || !file || /^\.editorlm\//i.test(file) ||
      (this.changed && pathKey(this.changed.file) !== pathKey(file))) this.global = true;
    // A local SQLite event can be the last notification in the burst. Keep the
    // actual document URI, including its original filesystem spelling.
    else if (!this.global) this.changed = { file, uri };
    clearTimeout(this.timer);
    const flush = () => {
      if (this.disposed || !this.available()) { this.timer = undefined; return; }
      // A previous journal event can arrive during the next save, after COMMIT
      // but before the async lock release and rows.saved(). Wait just for this
      // window's database writes. Document changes always retain their own timer.
      const pending = this.databaseEvent && !this.global && !this.changed && pendingTagWrite(this.root);
      if (pending) {
        const ticket = this.timer;
        void pending.then(() => {
          if (!this.disposed && this.timer === ticket) this.timer = setTimeout(flush, 0);
        });
        return;
      }
      this.timer = undefined;
      if (this.databaseEvent) {
        this.databaseEvent = false;
        if (!this.rows.currentLocalWrite()) this.global = true;
      }
      if (!this.global && !this.changed) return;
      const single = this.global ? undefined : this.changed;
      this.global = false;
      this.changed = undefined;
      this.editor.refresh(single?.file, true);
      this.viewers.refresh(single?.uri);
      this.view.refresh();
    };
    this.timer = setTimeout(flush, 450);
  }

  async renamed(files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]) {
    this.guard();
    const moves = files.flatMap(item => {
      try {
        const from = localPath(this.root, item.oldUri), to = localPath(this.root, item.newUri);
        return from && to && !from.startsWith(".") && !to.startsWith(".") ? [{ from, to }] : [];
      } catch { return []; }
    });
    if (!moves.length || !tagToken(this.root)) return;
    try { await moveTags(this.root, moves); }
    finally { this.invalidate(); }
  }

  show(focus?: PanelFocus) { this.guard(); return this.view.show(focus); }

  async checked(token?: string) {
    this.guard();
    const view = await verifyTags(this.root, { data: this.rows.read(), editor: true, dirty,
      files: token === undefined ? this.painting : undefined, trails: this.editor.trails() });
    this.guard();
    if (token !== undefined && view.fingerprint !== token) throw new TagError("changed");
    return view;
  }

  async state(): Promise<PanelState> {
    try {
      const view = await this.checked();
      const source = this.currentPath();
      const current = source && [...view.data.documents.values()].find(d => pathKey(d.path) === pathKey(source))?.id;
      const quick = this.assignments.recent && this.editor.hasManualSelection() ? view.data.tags.get(this.assignments.recent)?.name : undefined;
      const state = panel(view, this.scopeId, current, quick, this.editor.highlights);
      if (state.canUndo) state.undoBatchFor = this.assignments.undoBatchFor(view.data.token);
      return state;
    } catch (error) {
      this.guard();
      return { scopeId: this.scopeId, token: randomUUID(), locale: getInterfaceLocale(), error: explanation(error),
        tags: [], documents: [], passages: [], canUndo: false, canRedo: false, highlightsVisible: this.editor.highlights };
    }
  }

  private async passage(quick: boolean) {
    this.guard();
    if (!quick && await this.viewers.tagActive()) return true;
    const selected = await this.editor.captureCurrent(quick);
    if (selected) {
      const result = await this.assignments.passage(selected.target, selected.guard, quick);
      if (quick && result) await selected.refocus().catch(() => {});
      return result;
    }
    if (quick || this.assignments.reselect) throw new TagError("invalid");
    if (vscode.window.activeTextEditor && !vscode.window.activeTextEditor.selection.isEmpty) return false;
    const file = this.currentPath();
    if (!file) throw new TagError("invalid");
    const whole = tr("תייג מסמך שלם", "Tag whole document");
    if (whole !== await vscode.window.showInformationMessage(tr("סמנו את המילים לתייג, או בחרו את המסמך כולו.",
      "Select words to tag or choose the whole document."), whole)) return false;
    return this.assignments.documents([file]);
  }

  async command(name: string, uri?: vscode.Uri, selected?: readonly vscode.Uri[]) {
    this.guard();
    if (name === "show") return this.show();
    if (name === "documents") return this.assignments.explorer(uri, selected);
    if (name === "passage" || name === "quick") return this.passage(name === "quick");
    if (name === "details") {
      const ids = this.editor.idsAtCursor();
      if (!ids.length) {
        void vscode.window.showInformationMessage(tr("אין תגיות במיקום הסמן או בבחירה.", "There are no tags at the cursor or in the selection."));
        return false;
      }
      return this.show(ids.length === 1 ? { passageId: ids[0] } : { passageIds: ids });
    }
    if (name === "back") return this.navigation.back();
    if (name === "undo" || name === "redo" || name === "toggle") {
      const action = name === "toggle" ? "toggleHighlights" : name;
      return this.perform({ type: action }, (await this.checked()).fingerprint);
    }
    const target = uri ?? activeUri();
    if (!target) throw new TagError("invalid");
    if (name === "preview") return this.navigation.preview(target);
    if (name === "text" || name === "open") {
      const file = this.editor.source(target);
      try { return await this.navigation.openFile(file, name === "text"); }
      catch (error) {
        if (!(error instanceof TagError) || error.code !== "unavailable") throw error;
        const whole = tr("תייג מסמך שלם", "Tag whole document");
        if (whole === await vscode.window.showInformationMessage(explanation(error), whole))
          return this.assignments.documents([file]);
      }
    }
  }

  async perform(action: PanelAction, token: string): Promise<boolean> {
    this.guard();
    if (action.type === "refresh") { this.refresh(); return true; }
    const common = await utility(action, this.root, this.guard, this.promptToken);
    if (common !== undefined) {
      if (common && action.type !== "help") this.refresh();
      return common;
    }
    const state = await this.checked(token);
    if (action.type === "toggleHighlights") {
      this.editor.highlights = !this.editor.highlights;
      this.refresh();
      return true;
    }
    if (action.type === "quickTag") return this.passage(true);
    if (action.type === "open" || action.type === "original") {
      await this.navigation.openChecked(state, action.id, action.type === "original");
      return true;
    }
    if (action.type === "openDocument") {
      const doc = state.loaded.get(action.id);
      if (!doc) throw new TagError("missing");
      await this.navigation.openFile(doc.identity.path);
      return true;
    }
    if (action.type === "reselect") {
      const old = state.data.passages.get(action.id), doc = old && state.loaded.get(old.documentId);
      if (!old || !doc) throw new TagError("missing");
      await this.navigation.openFile(doc.identity.path);
      this.guard();
      const next = this.assignments.reselect = { passage: old.id, document: old.documentId, token: state.data.token };
      const cancel = tr("ביטול", "Cancel");
      void vscode.window.showInformationMessage(tr("בחרו שוב את הקטע והפעילו ״תייג קטע״ כדי לאשר את השיוך.",
        "Select the passage again and use Tag Passage to confirm reassignment."), cancel).then(answer => {
        if (answer === cancel && this.assignments.reselect === next) this.assignments.reselect = undefined;
      });
      return true;
    }
    if ("ids" in action) return this.assignments.group(state, action.type.endsWith("Documents") ? "documents" : "passages",
      action.ids, action.type.startsWith("untag"));
    const saved = await manage(this.root, action, state, this.guard, this.promptToken);
    if (saved) this.refresh();
    return saved;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.uiTimer);
    clearTimeout(this.timer);
    clearTimeout(this.maintenance);
    this.prompts.cancel();
    this.prompts.dispose();
    this.view.dispose();
    this.viewers.dispose();
    this.editor.dispose();
  }
}
