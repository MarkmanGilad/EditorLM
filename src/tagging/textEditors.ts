import * as path from "node:path";
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { Positions, overlap, type EditTrail, type Span, type TextChange } from "./anchors.js";
import { visibleTranscriptPath } from "../transcription/visibleTranscript.js";
import type { Selection } from "./actions.js";
import { openedRange, TagFiles, type OpenedText, type TagDocument } from "./files.js";
import { checkedTarget, defaultTagColor, documentFor, markdown, pathKey, sha, TagError, type Anchor, type TagState } from "./model.js";
import { explanation, tr } from "./presentation.js";
import { verifyTags } from "./review.js";
import { tagToken } from "./store.js";

export const textScheme = "editorlm-tag-text";
export const normalized = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

export function localPath(root: string, uri: vscode.Uri) {
  if (uri.scheme !== "file" || uri.query) throw new TagError("outside_project");
  const relative = path.relative(root, uri.fsPath);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) throw new TagError("outside_project");
  return relative.split(path.sep).join("/").normalize("NFC");
}

export function activeUri(): vscode.Uri | undefined {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (tab instanceof vscode.TabInputCustom || tab instanceof vscode.TabInputText) return tab.uri;
  return vscode.window.activeTextEditor?.document.uri;
}

export function dirty(file: string) {
  return vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === "file" && path.relative(file, doc.uri.fsPath) === "");
}

interface VisibleMark { id: string; spans: Span[] }
type MarkHost = { data: () => TagState; available: () => boolean; selection: () => void; saved: (file: string) => void };

function selected(editor: vscode.TextEditor) {
  const doc = editor.document;
  const p = new Positions(doc.getText());
  const range = editor.selection;
  return { start: p.normalizedOffset(doc.offsetAt(range.start)), end: p.normalizedOffset(doc.offsetAt(range.end)) };
}

function editorRange(document: vscode.TextDocument, positions: Positions, span: Span) {
  return new vscode.Range(document.positionAt(positions.rawOffset(span.start)), document.positionAt(positions.rawOffset(span.end)));
}

export function markStyle(data: TagState, id: string) {
  const row = data.passages.get(id);
  const tags = row?.links.map(link => data.tags.get(link.tagId)!) ?? [];
  const label = tags.map(t => t.name).join(" · ") || tr("קטע שמור", "Saved passage");
  return { color: tags[0]?.color ?? defaultTagColor, label };
}

/** Native text editors and a read-only, opaque document for processed materials. No command URI can read a path. */
export class TagTextEditors implements vscode.Disposable, vscode.TextDocumentContentProvider {
  private readonly virtual = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly styles = new Map<string, vscode.TextEditorDecorationType>();
  private readonly listeners: vscode.Disposable[] = [];
  private readonly active = new WeakMap<vscode.TextEditor, VisibleMark[]>();
  private readonly updating = new WeakMap<vscode.TextEditor, number>();
  private readonly tracked = new Map<vscode.TextDocument, { previous: Positions; trail: EditTrail }>();
  private manual?: { editor: vscode.TextEditor; version: number; range: vscode.Selection };
  private disposed = false;
  private atCursor = false;
  private serial = 0;
  highlights = true;
  readonly onDidChange = this.emitter.event;

  constructor(private root: string, private host: MarkHost) {
    this.listeners.push(vscode.workspace.registerTextDocumentContentProvider(textScheme, this),
      vscode.window.onDidChangeVisibleTextEditors(editors => {
        for (const editor of editors) void this.decorate(editor);
      }),
      vscode.window.onDidChangeActiveTextEditor(editor => {
        if (this.manual && editor && editor !== this.manual.editor) this.manual = undefined;
        this.cursorContext();
        if (editor) void this.decorate(editor);
        this.host.selection();
      }),
      vscode.window.onDidChangeTextEditorSelection(event => {
        const editor = event.textEditor;
        if (editor !== vscode.window.activeTextEditor || !this.pathOf(editor.document.uri)) return;
        this.cursorContext();
        this.manual = event.selections.length === 1 && !editor.selection.isEmpty
          && (event.kind === vscode.TextEditorSelectionChangeKind.Mouse || event.kind === vscode.TextEditorSelectionChangeKind.Keyboard)
          ? { editor, version: editor.document.version, range: editor.selection } : undefined;
        this.host.selection();
      }),
      vscode.workspace.onDidChangeTextDocument(event => this.change(event)),
      vscode.workspace.onDidSaveTextDocument(doc => {
        if (this.pathOf(doc.uri)) this.host.saved(doc.uri.fsPath);
      }),
      vscode.workspace.onDidCloseTextDocument(doc => {
        this.tracked.delete(doc);
        if (doc.uri.scheme === textScheme) setTimeout(() => {
          if (!vscode.workspace.textDocuments.some(other => other.uri.toString() === doc.uri.toString())) this.virtual.delete(doc.uri.toString());
        }, 0);
      }));
  }

  private pathOf(uri: vscode.Uri): string | undefined {
    try {
      if (uri.scheme === textScheme) return this.virtual.get(uri.toString());
      const name = localPath(this.root, uri);
      return markdown(name) ? checkedTarget(name) : undefined;
    } catch { return; }
  }

  source(uri: vscode.Uri) {
    if (uri.scheme === textScheme) {
      const file = this.virtual.get(uri.toString());
      if (!file) throw new TagError("outside_project");
      return file;
    }
    return checkedTarget(localPath(this.root, uri));
  }

  async provideTextDocumentContent(uri: vscode.Uri) {
    const file = this.virtual.get(uri.toString());
    if (!file || !this.host.available() || this.disposed) return "";
    try {
      const files = new TagFiles(this.root);
      const doc = await files.read(file);
      await files.validate();
      if (!this.host.available() || this.disposed || this.virtual.get(uri.toString()) !== file) return "";
      return doc.content?.text ?? "";
    } catch { return ""; }
  }

  hasManualSelection() {
    const saved = this.manual;
    return !!saved && !saved.editor.document.isClosed && saved.editor.document.version === saved.version &&
      saved.editor.selection.isEqual(saved.range) && !saved.range.isEmpty;
  }

  async captureCurrent(manual: boolean) {
    const editor = manual && this.hasManualSelection() ? this.manual!.editor : manual ? undefined : vscode.window.activeTextEditor;
    if (!editor || !this.pathOf(editor.document.uri) || editor.selection.isEmpty || editor.selections.length !== 1) return;
    const doc = editor.document, selection = editor.selection, original = doc.getText(selection);
    if (doc.isDirty) {
      const save = tr("שמור והמשך", "Save and continue");
      const answer = await vscode.window.showInformationMessage(tr("לפני התיוג צריך לשמור את המסמך.", "Save the document before tagging."),
        { modal: true }, save);
      if (answer !== save) return;
      // A save prompt can outlive its project, even if the absolute path still exists.
      if (this.disposed || !this.host.available() || doc.isClosed) throw new TagError("changed");
      if (!await doc.save() || doc.getText(selection) !== original || !selection.isEqual(editor.selection)) throw new TagError("changed");
    }
    const version = doc.version;
    const target: Selection = { type: "text", source: this.source(doc.uri), ...selected(editor), normalizedHash: sha(normalized(doc.getText())) };
    const marked = manual ? this.manual : undefined;
    const stillHere = () => {
      const uri = activeUri();
      return !!marked && this.manual === marked && this.hasManualSelection() &&
        !!uri && uri.toString() === doc.uri.toString() && vscode.window.visibleTextEditors.includes(editor);
    };
    const guard = () => {
      if (manual && !stillHere()) throw new TagError("changed");
      if (!this.host.available() || doc.isClosed || doc.isDirty || doc.version !== version || editor.selections.length !== 1 ||
        !editor.selection.isEqual(selection) || (vscode.window.activeTextEditor && vscode.window.activeTextEditor !== editor)) throw new TagError("changed");
    };
    guard();
    const refocus = async () => {
      if (!stillHere() || !vscode.window.state.focused || !this.host.available() || this.disposed) return;
      // Focus the still-active group without reopening or switching a tab.
      await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
    };
    return { target, guard, editor, refocus };
  }

  idsAtCursor() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || this.disposed || editor.document.isDirty || !this.active.get(editor)?.length) return [];
    // Compare native offsets on cursor moves. Conversion from canonical LF
    // coordinates is done once while painting, even when highlights are off.
    const span = { start: editor.document.offsetAt(editor.selection.start), end: editor.document.offsetAt(editor.selection.end) };
    return (this.active.get(editor) ?? []).filter(item => item.spans.some(s => span.start === span.end
      ? s.start <= span.start && span.start < s.end : overlap(s, span))).map(i => i.id);
  }

  private cursorContext() {
    const next = this.idsAtCursor().length > 0;
    if (next === this.atCursor) return;
    this.atCursor = next;
    void vscode.commands.executeCommand("setContext", "editorlm.tagsAtCursor", next);
  }

  private clear(editor: vscode.TextEditor) {
    this.updating.set(editor, ++this.serial);
    this.active.delete(editor);
    if (editor === vscode.window.activeTextEditor) this.cursorContext();
    for (const style of this.styles.values()) editor.setDecorations(style, []);
  }

  private change(event: vscode.TextDocumentChangeEvent) {
    const doc = event.document;
    if (!event.contentChanges.length || !this.pathOf(doc.uri)) return;
    this.manual = undefined;
    for (const editor of vscode.window.visibleTextEditors) if (editor.document === doc) this.clear(editor);
    if (!doc.isDirty) {
      this.tracked.delete(doc);
      for (const editor of vscode.window.visibleTextEditors) if (editor.document === doc) void this.decorate(editor);
      return;
    }
    const tracked = this.tracked.get(doc);
    if (!tracked) return;
    try {
      if (tracked.trail.batches.length >= 500) throw new TagError("too_large");
      const p = tracked.previous;
      const changes: TextChange[] = event.contentChanges.map(c => ({
        start: p.normalizedOffset(c.rangeOffset), end: p.normalizedOffset(c.rangeOffset + c.rangeLength),
        text: c.text.replace(/\r\n?/g, "\n"),
      })).sort((a, b) => b.start - a.start);
      let after = p.text;
      for (const edit of changes) after = after.slice(0, edit.start) + edit.text + after.slice(edit.end);
      const current = new Positions(doc.getText());
      if (after !== current.text) throw new TagError("changed");
      tracked.previous = current;
      tracked.trail.batches.push(changes);
      tracked.trail.to = sha(current.raw);
    } catch { this.tracked.delete(doc); }
  }

  trails() {
    const paths = new Map<string, EditTrail>();
    for (const [doc, value] of this.tracked) {
      const source = this.pathOf(doc.uri);
      if (source && value.trail.batches.length && !doc.isDirty) paths.set(pathKey(source), value.trail);
    }
    return paths;
  }

  private style(color: string) {
    const found = this.styles.get(color);
    if (found) return found;
    const style = vscode.window.createTextEditorDecorationType({
      backgroundColor: color + "38", borderColor: color, borderStyle: "solid", borderWidth: "0 0 2px 0",
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed, overviewRulerColor: color,
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });
    this.styles.set(color, style);
    return style;
  }

  private async decorate(editor: vscode.TextEditor, verification?: TagFiles) {
    const doc = editor.document, source = this.pathOf(doc.uri);
    if (!source || this.disposed || !this.host.available() || doc.isDirty) return;
    const ticket = ++this.serial;
    this.updating.set(editor, ticket);
    const valid = () => this.updating.get(editor) === ticket && !doc.isClosed && !doc.isDirty && this.host.available() && !this.disposed;
    try {
      if (!tagToken(this.root)) { if (valid()) this.clear(editor); return; }
      const data = this.host.data();
      if (![...data.documents.values()].some(d => pathKey(d.path) === pathKey(source)) && !source.startsWith("work/transcripts/")) {
        if (valid()) this.clear(editor);
        return;
      }
      const files = verification ?? new TagFiles(this.root);
      const opened = await files.opened(source), content = opened.doc.content;
      const saved = documentFor(data, opened.doc.identity);
      const positions = new Positions(doc.getText());
      if (!content || !saved || (opened.visible ?? content.positions).text !== positions.text) {
        if (valid()) this.clear(editor);
        return;
      }
      const verified = await verifyTags(this.root, { data, files, editor: true, ids: new Set([saved.id]), trails: this.trails(), dirty });
      if (!valid()) return;
      this.clear(editor);
      if (content.editable && doc.uri.scheme === "file") {
        const from = content.version.canonicalTextSha256!;
        this.tracked.set(doc, { previous: positions, trail: { from, to: from, batches: [] } });
      }
      const marks: VisibleMark[] = [];
      const groups = new Map<string, vscode.DecorationOptions[]>();
      for (const [id, a] of verified.active) {
        const spans = a.parts.map(part => openedRange(opened, part));
        marks.push({ id, spans: spans.map(s => ({ start: positions.rawOffset(s.start), end: positions.rawOffset(s.end) })) });
        if (!this.highlights) continue;
        const { color, label } = markStyle(verified.data, id);
        const decorations = groups.get(color) ?? [];
        const hoverMessage = new vscode.MarkdownString().appendText(label);
        for (const span of spans) decorations.push({ range: editorRange(doc, positions, span), hoverMessage });
        groups.set(color, decorations);
      }
      this.active.set(editor, marks);
      if (editor === vscode.window.activeTextEditor) this.cursorContext();
      for (const [color, decorations] of groups) editor.setDecorations(this.style(color), decorations);
    } catch {
      if (valid()) this.clear(editor);
    }
  }

  refresh(changed?: string, updateContent = false, verification?: TagFiles) {
    if (this.disposed) return;
    if (updateContent) for (const [key, source] of this.virtual) {
      if (!changed || pathKey(source) === pathKey(changed)) this.emitter.fire(vscode.Uri.parse(key));
    }
    for (const editor of vscode.window.visibleTextEditors) {
      const source = this.pathOf(editor.document.uri);
      if (!source || changed && pathKey(changed) !== pathKey(source)) continue;
      if (updateContent) this.clear(editor);
      void this.decorate(editor, verification);
    }
  }

  async show(opened: OpenedText, anchor?: Anchor, page?: number) {
    const { doc, visible } = opened, content = doc.content;
    if (!content || !this.host.available() || this.disposed) throw doc.error ?? new TagError("unavailable");
    let uri: vscode.Uri;
    const direct = !!visible || markdown(doc.identity.path) && content.direct;
    if (direct) {
      uri = vscode.Uri.file(visible ? path.join(this.root, this.visibleFile(doc)) : doc.physical);
    } else {
      const current = [...this.virtual].find(([, name]) => pathKey(name) === pathKey(doc.identity.path));
      uri = current ? vscode.Uri.parse(current[0]) : vscode.Uri.from({
        scheme: textScheme, path: "/" + randomUUID() + "/" + path.basename(doc.identity.path) + tr(" · טקסט לתיוג", " · Text for tagging"),
      });
      this.virtual.set(uri.toString(), doc.identity.path);
    }
    let document = await vscode.workspace.openTextDocument(uri);
    if (!direct && document.languageId !== textScheme) document = await vscode.languages.setTextDocumentLanguage(document, textScheme);
    const positions = new Positions(document.getText());
    if (!this.host.available() || document.isDirty || positions.text !== (visible ?? content.positions).text) throw new TagError("changed");
    const version = document.version;
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    if (this.disposed || !this.host.available() || editor.document !== document ||
        document.isClosed || document.isDirty || document.version !== version) throw new TagError("changed");
    this.manual = undefined;
    if (anchor) {
      const first = editorRange(document, positions, openedRange(opened, anchor.parts[0]!));
      editor.selection = new vscode.Selection(first.start, first.end);
      editor.revealRange(first, vscode.TextEditorRevealType.InCenter);
    } else if (page) {
      const first = content.units.find(u => u.location === "page[" + page + "]");
      if (first) editor.revealRange(editorRange(document, positions, first), vscode.TextEditorRevealType.AtTop);
      else void vscode.window.showInformationMessage(explanation(new TagError("unmapped")));
    }
    void this.decorate(editor);
    return editor;
  }

  private visibleFile(doc: TagDocument) {
    return visibleTranscriptPath(doc.identity.path);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cursorContext();
    this.manual = undefined;
    // Retire retained virtual tabs while the content provider is still registered.
    // It now returns empty text, even if the very same path belongs to a new project.
    for (const editor of vscode.window.visibleTextEditors) if (this.pathOf(editor.document.uri)) this.clear(editor);
    for (const key of this.virtual.keys()) this.emitter.fire(vscode.Uri.parse(key));
    for (const item of this.listeners) item.dispose();
    for (const item of this.styles.values()) item.dispose();
    this.emitter.dispose();
    this.virtual.clear();
    this.tracked.clear();
  }
}
