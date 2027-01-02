import { createHash, randomUUID } from "node:crypto";
import type { InterfaceLocale } from "../core/languages.js";
import type { SourceVersion } from "../sources/sourceRegistry.js";
import { tagSearchKey, type ContentKind, type PanelTag } from "./panelContract.js";

export type TagProblem = "invalid" | "duplicate" | "changed" | "outside_project" | "missing" | "unavailable"
  | "unmapped" | "mixed" | "technical" | "reading_order" | "recovery_required" | "disk_full" | "busy" | "conflict" | "too_large";

export class TagError extends Error {
  constructor(public readonly code: TagProblem) { super("tagging_" + code); }
}

export const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
export const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export const validHash = (hash: unknown): hash is string => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
export const markdown = (relative: string) => /\.(?:md|markdown)$/i.test(relative);
export const asRelative = (relative: string) => relative.normalize("NFC");
export const pathKey = (relative: string) => process.platform === "win32" ? asRelative(relative).toLowerCase() : asRelative(relative);

export function checkedTarget(relative: string): string {
  const parts = relative.split("/");
  if (!relative || relative.length > 32_767 || /[\\:\x00-\x1f]/.test(relative)
    || parts.some(part => !part || /[. ]$/.test(part) || /^(?:\.git|\.editorlm|\.codex|\.claude|\.vscode)$/i.test(part))
    || !markdown(relative) && !(parts[0] === "sources" && parts.length > 1)) throw new TagError("outside_project");
  return asRelative(relative);
}

export const defaultTagColor = "#e8b439";
export function cleanName(name: string): string {
  const value = name.trim().replace(/\s+/gu, " ").normalize("NFC");
  if (value.length > 120 || !tagSearchKey(value) || /[\x00-\x1f\x7f]/.test(value)) throw new TagError("invalid");
  return value;
}

export interface Tag extends PanelTag { created: number; updated: number }
export interface Link { tagId: string; at: number }
export interface DocumentIdentity {
  path: string;
  hash: string;
  sourceId?: string;
  versionId?: string;
}
export interface TaggedDocument extends DocumentIdentity {
  id: string;
  links: Link[];
  convertedFrom?: DocumentIdentity;
}
export interface Segment {
  provider: string;
  piece: number;
  id: number;
  startMs: number;
  endMs: number;
  speaker?: string;
}
export interface Part {
  // Positions in canonical text normalized to LF without an initial BOM.
  start: number;
  end: number;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  unit: string;
  unitHash: string;
  relativeStart: number;
  join?: string; // saved line breaks between independently anchored pieces
  text: string;
  prefix: string;
  suffix: string;
  occurrences: 1 | 2; // 2 means not unique (at least two)
  location: string;
  kind: string;
  origin: string;
  caveats: string[];
  searchUnits?: string[];
  segment?: Segment;
}
export interface Anchor {
  version: SourceVersion;
  mapHash?: string;
  kind: ContentKind;
  start: number;
  end: number;
  text: string;
  parts: Part[];
}
export interface Passage {
  id: string;
  documentId: string;
  created: number;
  updated: number;
  original: string;
  anchor: Anchor;
  links: Link[];
  note?: { text: string; created: number; updated: number };
  review?: true;
}
export interface TagState {
  revision: number;
  token: string;
  canUndo: boolean;
  canRedo: boolean;
  documents: Map<string, TaggedDocument>;
  tags: Map<string, Tag>;
  passages: Map<string, Passage>;
}
export function emptyState(): TagState {
  return { revision: 0, token: "", canUndo: false, canRedo: false, documents: new Map(), tags: new Map(), passages: new Map() };
}

// Only the UI passes an explicit display locale. Keep the order used by
// existing queries stable, including their paging and selection tokens.
export function orderedTags(data: TagState, locale: InterfaceLocale = "he"): Tag[] {
  const recent = new Map<string, number>();
  for (const rows of [data.documents, data.passages]) {
    for (const item of rows.values()) {
      for (const { tagId, at } of item.links) recent.set(tagId, Math.max(at, recent.get(tagId) ?? 0));
    }
  }
  return [...data.tags.values()].sort((a, b) => (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0)
    || a.name.localeCompare(b.name, locale));
}

export function filterTags<T extends PanelTag>(tags: readonly T[], query: string, anywhere = false, locale: InterfaceLocale = "he"): T[] {
  const term = tagSearchKey(query);
  if (!term) return [...tags];
  return tags.filter(tag => anywhere ? tagSearchKey(tag.name).includes(term) : tagSearchKey(tag.name).startsWith(term))
    .sort((a, b) => Number(tagSearchKey(b.name) === term) - Number(tagSearchKey(a.name) === term) || a.name.localeCompare(b.name, locale));
}

export function documentFor(state: TagState, identity: DocumentIdentity): TaggedDocument | undefined {
  const byPath = [...state.documents.values()].find(doc => pathKey(doc.path) === pathKey(identity.path));
  const bySource = identity.sourceId && [...state.documents.values()].find(doc => doc.sourceId === identity.sourceId);
  if (byPath && (bySource && byPath.id !== bySource.id || byPath.sourceId && byPath.sourceId !== identity.sourceId
    || !byPath.sourceId && identity.sourceId && identity.hash !== byPath.hash)) throw new TagError("conflict");
  return bySource || byPath;
}

export function sameTarget(a: DocumentIdentity, b: DocumentIdentity) {
  return pathKey(a.path) === pathKey(b.path) && a.sourceId === b.sourceId && a.versionId === b.versionId && a.hash === b.hash;
}

export function sameSelection(a: Anchor, b: Anchor): boolean {
  return a.version.sourceId === b.version.sourceId && a.version.versionId === b.version.versionId
    && a.version.canonicalRevision === b.version.canonicalRevision && a.version.sourceSha256 === b.version.sourceSha256
    && a.version.canonicalTextSha256 === b.version.canonicalTextSha256 && a.mapHash === b.mapHash
    && a.start === b.start && a.end === b.end && a.kind === b.kind && a.text === b.text
    && a.parts.length === b.parts.length && a.parts.every((p, i) => p.unit === b.parts[i]?.unit && p.start === b.parts[i]?.start && p.end === b.parts[i]?.end);
}

export type TargetType = "documents" | "passages";
export type Entity = TaggedDocument | Tag | Passage;
export type Change = { table: TargetType | "tags"; id: string; before?: Entity; after?: Entity };
export type TagChoice = { id: string } | { create: string };

function linked(current: Link[], targets: string[], at: number, remove: boolean): Link[] {
  if (remove) return current.filter(link => !targets.includes(link.tagId));
  const existing = new Set(current.map(link => link.tagId));
  return current.concat([...new Set(targets)].filter(id => !existing.has(id)).map(tagId => ({ tagId, at })))
    .sort((a, b) => a.at - b.at || (a.tagId < b.tagId ? -1 : a.tagId > b.tagId ? 1 : 0));
}

/** Shared editing semantics. No side effects before the store accepts the full change set. */
export class TagEdit {
  readonly data: TagState;
  private readonly at = Date.now();

  constructor(readonly before: TagState) {
    this.data = { ...before, documents: new Map(before.documents), tags: new Map(before.tags), passages: new Map(before.passages) };
  }

  changes(): Change[] {
    const operations: Change[] = [];
    for (const table of ["documents", "tags", "passages"] as const) {
      const prev = this.before[table], next = this.data[table];
      for (const [id, item] of next) if (item !== prev.get(id))
        operations.push({ table, id, ...(prev.has(id) ? { before: prev.get(id) } : {}), after: item });
      for (const [id, item] of prev) if (!next.has(id)) operations.push({ table, id, before: item });
    }
    return operations;
  }

  editTag(name: string, color = defaultTagColor, definition = "", id?: string): Tag {
    name = cleanName(name);
    if (!/^#[0-9a-f]{6}$/i.test(color) || definition.length > 2000) throw new TagError("invalid");
    if ([...this.data.tags.values()].some(t => t.name === name && t.id !== id)) throw new TagError("duplicate");
    const previous = id ? this.data.tags.get(id) : undefined;
    if (id && !previous) throw new TagError("changed");
    if (previous && previous.name === name && previous.color === color && previous.definition === definition) return previous;
    const tag: Tag = { id: id ?? randomUUID(), created: previous?.created ?? this.at, updated: this.at, name, color, definition };
    this.data.tags.set(tag.id, tag);
    return tag;
  }

  document(identity: DocumentIdentity): TaggedDocument {
    const previous = documentFor(this.data, identity);
    if (previous && sameTarget(previous, identity)) return previous;
    const doc = { ...(previous ?? { id: randomUUID(), links: [] }), ...identity };
    this.data.documents.set(doc.id, doc);
    return doc;
  }

  link(table: TargetType, ids: string[], choices: TagChoice[], remove = false) {
    if (!ids.length || !choices.length || remove && choices.some(choice => "create" in choice)) throw new TagError("invalid");
    const tagIds = choices.map(choice => "id" in choice ? choice.id : this.editTag(choice.create).id);
    if (tagIds.some(id => !this.data.tags.has(id))) throw new TagError("changed");
    for (const id of new Set(ids)) {
      const item = this.data[table].get(id);
      if (!item) throw new TagError("changed");
      const links = linked(item.links, tagIds, this.at, remove);
      if (links.length === item.links.length) continue;
      if ("anchor" in item) {
        if (item.review) throw new TagError("changed");
        this.data.passages.set(id, { ...item, links, updated: this.at });
      } else this.data.documents.set(id, { ...item, links });
    }
    return tagIds;
  }

  passage(documentId: string, anchor: Anchor, reassignedId?: string): Passage {
    if (!this.data.documents.has(documentId)) throw new TagError("changed");
    const match = [...this.data.passages.values()].find(p => p.documentId === documentId && !p.review && sameSelection(p.anchor, anchor));
    if (match && !reassignedId) return match;
    const previous = reassignedId && this.data.passages.get(reassignedId);
    if (reassignedId && (!previous || previous.documentId !== documentId || match && match.id !== reassignedId)) throw new TagError("conflict");
    const item: Passage = previous ? { ...previous, anchor, updated: this.at }
      : { id: randomUUID(), documentId, anchor, original: anchor.text, links: [], created: this.at, updated: this.at };
    delete item.review;
    this.data.passages.set(item.id, item);
    return item;
  }

  memo(id: string, text: string) {
    if (text.length > 16_000 || text.includes("\0")) throw new TagError("invalid");
    const item = this.data.passages.get(id);
    if (!item) throw new TagError("changed");
    if ((item.note?.text ?? "") === text) return;
    const next = { ...item, updated: this.at };
    if (text.trim()) next.note = { text, updated: this.at, created: item.note?.created ?? this.at };
    else delete next.note;
    this.data.passages.set(id, next);
  }

  deleteTag(id: string) {
    if (!this.data.tags.delete(id)) throw new TagError("changed");
    for (const doc of this.data.documents.values()) {
      const links = doc.links.filter(link => link.tagId !== id);
      if (links.length !== doc.links.length) this.data.documents.set(doc.id, { ...doc, links });
    }
    for (const passage of this.data.passages.values()) {
      const links = passage.links.filter(link => link.tagId !== id);
      if (links.length !== passage.links.length) this.data.passages.set(passage.id, { ...passage, links, updated: this.at });
    }
  }
}
