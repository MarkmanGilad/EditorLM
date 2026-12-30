import { isDeepStrictEqual } from "node:util";
import { isMediaSourcePath } from "../shared/sourceFormats.js";
import { anchorFor } from "./anchors.js";
import { checkViewerSelection } from "./checkViewerSelection.js";
import type { ViewerFragment } from "./viewerContract.js";
import { added } from "./content.js";
import { selectOpened, TagFiles, type OpenedText } from "./files.js";
import { documentFor, sameTarget, sha, TagEdit, TagError, type Anchor, type DocumentIdentity,
  type Entity, type TagChoice, type TagState, type TargetType } from "./model.js";
import { requirePassages, verifyTags, type VerifiedTags } from "./review.js";
import { readTags, writeTags } from "./store.js";
import type { TagEditorState } from "./editorState.js";

export type Selection =
  | { type: "text"; source: string; start: number; end: number; normalizedHash: string }
  | { type: "viewer"; source: string; start: number; end: number; sourceSha256: string; canonicalTextSha256: string; quote: string; fragments?: ViewerFragment[] };

export interface Capture {
  selection: Selection;
  identity: DocumentIdentity;
  anchor: Anchor;
  data: TagState;
  existing?: string;
}

function extract(opened: OpenedText, selection: Selection) {
  const { content, error } = opened.doc;
  if (!content) throw error ?? new TagError("unavailable");
  if (selection.type === "text") {
    if (sha((opened.visible ?? content.positions).text) !== selection.normalizedHash) throw new TagError("changed");
    return selectOpened(opened, selection);
  }
  if (!opened.doc.canonical || content.version.sourceSha256 !== selection.sourceSha256 ||
    content.version.canonicalTextSha256 !== selection.canonicalTextSha256 ||
    content.positions.raw.slice(selection.start, selection.end) !== selection.quote) throw new TagError("changed");
  const anchor = anchorFor(content, content.positions.normalizedOffset(selection.start), content.positions.normalizedOffset(selection.end));
  checkViewerSelection(opened.doc, anchor, selection.fragments);
  return anchor;
}

export async function capture(root: string, selection: Selection, session?: TagEditorState): Promise<Capture> {
  const files = new TagFiles(root);
  const opened = await files.opened(selection.source);
  const { identity } = opened.doc, anchor = extract(opened, selection);
  const old = session?.read() ?? readTags(root, "editor");
  const saved = documentFor(old, identity);
  const data = (await verifyTags(root, { files, data: old, editor: true, ids: new Set(saved ? [saved.id] : []) })).data;
  if (!saved) return { data, identity, anchor, selection };
  const existing = new TagEdit(data).passage(saved.id, anchor).id;
  return { data, identity, anchor, selection, ...(data.passages.has(existing) ? { existing } : {}) };
}

export interface PassageUpdate {
  tags: TagChoice[];
  memo?: string;
  highlightOnly?: true;
  reselect?: string;
  guard?: () => void;
}

/** Reopen from disk after the picker closes. Never use a different editor's selected text. */
export async function saveCapture(root: string, pending: Capture, input: PassageUpdate, session?: TagEditorState) {
  const files = new TagFiles(root);
  const opened = await files.opened(pending.selection.source);
  const anchor = extract(opened, pending.selection);
  if (!sameTarget(pending.identity, opened.doc.identity) || !isDeepStrictEqual(pending.anchor, anchor)) throw new TagError("changed");
  if (input.highlightOnly && (input.tags.length || input.memo !== undefined || input.reselect)) throw new TagError("invalid");
  if (!input.highlightOnly && !input.reselect && !input.tags.length && !input.memo?.trim()
      && !(pending.existing && input.memo !== undefined)) throw new TagError("invalid");
  const edit = new TagEdit(pending.data), doc = edit.document(opened.doc.identity);
  if (input.reselect && !pending.data.passages.has(input.reselect)) throw new TagError("changed");
  const item = edit.passage(doc.id, anchor, input.reselect);
  const tags = input.tags.length ? edit.link("passages", [item.id], input.tags) : [];
  if (input.memo !== undefined) edit.memo(item.id, input.memo);
  const token = await writeTags(root, pending.data.token, edit.changes(), {
    validate: async () => { await files.validate(); input.guard?.(); }, confirm: files.confirm,
  });
  session?.saved(edit.data, token);
  return { token, id: item.id, tags, documentId: doc.id, changed: token !== pending.data.token, files };
}

export interface DocumentBatch {
  data: TagState;
  files: string[];
  identities: DocumentIdentity[];
}

export async function prepareDocuments(root: string, selected: string[]): Promise<DocumentBatch> {
  if (!selected.length) throw new TagError("invalid");
  const data = readTags(root, "editor");
  const files = new TagFiles(root);
  const identities = new Map<string, DocumentIdentity>();
  for (const relative of selected) {
    const { doc } = await files.opened(relative, false);
    documentFor(data, doc.identity);
    identities.set(doc.identity.path, doc.identity);
  }
  await files.validate();
  return { data, files: selected, identities: [...identities.values()] };
}

export interface GroupEdit {
  edit: TagEdit;
  ids: string[];
  documents: number;
  changes: number;
  unchanged: number;
  additions: number;
}

function difference(before: Entity, after: Entity) {
  if (!("links" in before) || !("links" in after)) throw new TagError("invalid");
  return Math.abs(after.links.length - before.links.length);
}

export function planGroup(edit: TagEdit, table: TargetType, targets: string[], choices: TagChoice[], remove = false): GroupEdit {
  const ids = [...new Set(targets)];
  const before = ids.map(id => edit.data[table].get(id)!);
  if (!ids.length || before.some(row => !row)) throw new TagError("changed");
  const tags = edit.link(table, ids, choices, remove);
  const changes = ids.reduce((n, id, i) => n + difference(before[i]!, edit.data[table].get(id)!), 0);
  return { edit, ids, changes, documents: new Set(before.map(row => "anchor" in row ? row.documentId : row.id)).size,
    unchanged: ids.length * new Set(tags).size - changes,
    additions: before.filter(row => "anchor" in row && added(row.anchor)).length };
}

export function planDocuments(batch: DocumentBatch, tags: TagChoice[]) {
  const edit = new TagEdit(batch.data);
  return planGroup(edit, "documents", batch.identities.map(identity => edit.document(identity).id), tags);
}

export async function saveDocuments(root: string, batch: DocumentBatch, group: GroupEdit, guard?: () => void) {
  const files = new TagFiles(root);
  const current = new Map<string, DocumentIdentity>();
  for (const file of batch.files) {
    const { doc } = await files.opened(file, isMediaSourcePath(file));
    current.set(doc.identity.path, doc.identity);
  }
  if (!isDeepStrictEqual(batch.identities, [...current.values()])) throw new TagError("changed");
  const token = await writeTags(root, batch.data.token, group.edit.changes(), { bulk: group.ids.length > 1,
    validate: async () => { await files.validate(); guard?.(); }, confirm: files.confirm });
  return { token, files };
}

export function checkGroup(verified: VerifiedTags, ids: string[], table: TargetType) {
  if (table === "passages") requirePassages(verified, ids);
  else if (!ids.length || ids.some(id => !verified.loaded.has(id))) throw new TagError("changed");
}
