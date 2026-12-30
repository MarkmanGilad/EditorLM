import * as vscode from "vscode";
import { ProjectBoundary } from "../shared/projectBoundary.js";
import { visibleTranscriptPath } from "../transcription/visibleTranscript.js";
import { TagFiles, type TagDocument } from "./files.js";
import { sameContent } from "./anchors.js";
import { tagToken } from "./store.js";
import { checkedTarget, documentFor, markdown, pathKey, TagError, type Anchor } from "./model.js";
import { slideNumber, tr } from "./presentation.js";
import { verifyTags, type VerifiedTags } from "./review.js";
import type { TagEditorState } from "./editorState.js";
import { dirty, localPath, markStyle, type TagTextEditors } from "./textEditors.js";
import type { TagViewers, ViewerSnapshot } from "./viewerContract.js";

export function viewerHighlights(doc: TagDocument, checked: VerifiedTags): ViewerSnapshot["highlights"] {
  const content = doc.content;
  if (!doc.canonical || !content || checked.issues.size) return [];
  const { positions } = content;
  const result: ViewerSnapshot["highlights"] = [];
  for (const [id, anchor] of checked.active) {
    const belonging = checked.data.passages.get(id);
    if (!belonging || checked.loaded.get(belonging.documentId) !== doc) continue;
    const style = markStyle(checked.data, id);
    for (const part of anchor.parts) {
      const start = positions.rawOffset(part.start), end = positions.rawOffset(part.end);
      result.push({ id, start, end, quote: positions.raw.slice(start, end), ...style });
    }
  }
  return result;
}

export class TagNavigation {
  private last?: string;
  constructor(private root: string, private text: TagTextEditors, private viewers: () => TagViewers,
    private guard: () => void, private rows: TagEditorState) {}

  async snapshot(uri: vscode.Uri): Promise<ViewerSnapshot | undefined> {
    this.guard();
    const source = checkedTarget(localPath(this.root, uri));
    if (!/\.(pdf|docx)$/i.test(source) || dirty(uri.fsPath)) return;
    const files = new TagFiles(this.root);
    const doc = await files.read(source);
    if (!doc.canonical || !doc.content) return;
    const data = this.rows.read();
    const saved = documentFor(data, doc.identity);
    const view = await verifyTags(this.root, { files, data, editor: true, ids: new Set(saved ? [saved.id] : []), dirty });
    this.guard();
    return { root: this.root, source, uri, annotationToken: view.data.token, canonical: doc.canonical,
      highlights: this.text.highlights ? viewerHighlights(doc, view) : [] };
  }

  private async displayOriginal(doc: TagDocument, anchor?: Anchor) {
    const uri = vscode.Uri.file(doc.physical);
    if (/\.pdf$/i.test(uri.path)) {
      const page = anchor && /^page\[(\d+)\]$/.exec(anchor.parts[0]!.location)?.[1];
      if (page) await vscode.commands.executeCommand("editorlm.openPreviewPdfPage", uri.with({ fragment: "page=" + page }));
      else await vscode.commands.executeCommand("vscode.openWith", uri, "editorlm.pdfView", { preview: false });
      return true;
    }
    if (/\.docx$/i.test(uri.path)) {
      await vscode.commands.executeCommand("vscode.openWith", uri, "ooxmlViewer.docxEditor", { preview: false });
      return true;
    }
    if (/\.pptx$/i.test(uri.path) && anchor) {
      const slide = slideNumber(doc, anchor);
      if (!slide) return false;
      await vscode.commands.executeCommand("ooxmlViewer.openSlide", uri, slide);
      return true;
    }
    if (anchor?.parts[0]?.segment) {
      const files = new TagFiles(this.root);
      const opened = await files.opened(visibleTranscriptPath(doc.identity.path));
      if (!opened.visible || opened.doc.identity.hash !== doc.identity.hash ||
        opened.doc.content?.version.canonicalTextSha256 !== anchor.version.canonicalTextSha256) return false;
      await files.validate();
      this.guard();
      await this.text.show(opened, anchor);
      return true;
    }
    return false;
  }

  async openFile(source: string, textOnly = false, page?: number) {
    this.guard();
    const files = new TagFiles(this.root);
    const opened = await files.opened(source);
    await files.validate();
    this.guard();
    if (!textOnly && /\.(pdf|docx)$/i.test(source)) {
      try { if (await this.displayOriginal(opened.doc)) return; }
      catch { /* A missing or disabled internal viewer must never launch an external application. */ }
    }
    await this.text.show(opened, undefined, page);
  }

  async openChecked(view: VerifiedTags, id: string, original = false, forceText = false) {
    const passage = view.data.passages.get(id);
    const a = view.active.get(id), doc = passage && view.loaded.get(passage.documentId);
    if (!passage || !a || !doc) throw new TagError("changed");
    await view.files.validate();
    this.guard();
    if (dirty(doc.physical) || tagToken(this.root) !== view.data.token) throw new TagError("changed");
    let shown = false, requested: vscode.Uri | undefined;
    if (original) {
      try {
        if (await this.displayOriginal(doc, a)) { this.last = id; return; }
      } catch { /* safe text fallback */ }
    } else if (!forceText && this.text.highlights && /\.(?:pdf|docx)$/i.test(doc.identity.path)) {
      // Existing panels can predate the click, including a reassignment under
      // the same passage ID. The viewer must be showing the verified revision.
      requested = vscode.Uri.file(doc.physical);
      try {
        shown = await this.viewers().reveal(requested, id, snapshot =>
          snapshot.annotationToken === view.data.token && pathKey(snapshot.source) === pathKey(doc.identity.path)
          && sameContent(a, { version: snapshot.canonical.version, mapHash: snapshot.canonical.record.lastProcessed?.locationMapSha256 }));
      } catch { /* safe text fallback */ }
    }
    this.guard();
    try {
      await view.files.validate();
      this.guard();
      if (dirty(doc.physical) || tagToken(this.root) !== view.data.token) throw new TagError("changed");
    } catch (error) {
      if (requested) this.viewers().refresh(requested);
      throw error;
    }
    if (shown) { this.last = id; return; }
    if (original || !forceText && /\.(pdf|docx)$/i.test(doc.identity.path)) {
      void vscode.window.showInformationMessage(tr("לא ניתן לזהות בבטחה את המילים במציג. הקטע מסומן בטקסט המעובד.",
        "An exact viewer match is unavailable. The passage is shown in the processed text."));
    }
    await this.text.show({ doc }, a);
    this.last = id;
  }

  async back() {
    const id = this.last;
    if (!id) return;
    const data = this.rows.read(), item = data.passages.get(id);
    if (!item) throw new TagError("changed");
    const view = await verifyTags(this.root, { data, editor: true, ids: new Set([item.documentId]), dirty });
    return this.openChecked(view, id, false, true);
  }

  async preview(uri: vscode.Uri) {
    const path = this.text.source(uri);
    if (uri.scheme !== "file" || !markdown(path)) throw new TagError("invalid");
    if (await new ProjectBoundary(this.root).excludes(path)) throw new TagError("outside_project");
    this.guard();
    await vscode.commands.executeCommand("vscode.openWith", uri, "vscode.markdown.preview.editor", { preview: false });
  }
}
