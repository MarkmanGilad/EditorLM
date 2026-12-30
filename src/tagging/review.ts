import { isDeepStrictEqual } from "node:util";
import { withProjectPathCache } from "../shared/projectPaths.js";
import { anchorFor, currentAnchor, locate, portion, type Content, type EditTrail } from "./anchors.js";
import { problem, TagFiles, type TagDocument } from "./files.js";
import { documentFor, markdown, pathKey, sameTarget, sha, TagEdit, TagError, type Anchor, type Passage,
  type TaggedDocument, type TagState } from "./model.js";
import { readTags, tagToken, writeTags } from "./store.js";

export interface VerifiedTags {
  data: TagState;
  files: TagFiles;
  loaded: Map<string, TagDocument>;
  issues: Map<string, TagError>;
  active: Map<string, Anchor>;
  candidates: Map<string, Anchor>;
  fingerprint: string;
}

/** Never mutate the complete editor rows. Hidden records must survive unrelated saves.
 * A missing file still belongs to this project. An unchecked or foreign file does not. */
export function visibleTags({ data, loaded, issues }: VerifiedTags): TagState {
  if (loaded.size === data.documents.size) return data;
  const documents = new Map([...data.documents].filter(([id]) =>
    loaded.has(id) || issues.has(id) && issues.get(id)!.code !== "outside_project"));
  if (documents.size === data.documents.size) return data;
  const passages = new Map([...data.passages].filter(([, item]) => documents.has(item.documentId)));
  return { ...data, documents, passages };
}

interface Check {
  data?: TagState;
  files?: TagFiles;
  ids?: Set<string>;
  includeText?: boolean;
  trails?: ReadonlyMap<string, EditTrail>;
  dirty?: (file: string) => boolean;
  // A read-only call never repairs, moves, labels or approves an annotation.
  editor?: boolean;
}

function proposal(doc: Content, old: Anchor): Anchor | undefined {
  if (old.parts.length !== 1 || doc.version.sourceId !== old.version.sourceId ||
    doc.version.sourceId && doc.version.versionId !== old.version.versionId) return;
  const part = old.parts[0]!, unit = doc.byKey.get(part.unit);
  if (!unit || unit.type !== old.kind || unit.origin !== part.origin || unit.segment || (!part.prefix && !part.suffix)) return;
  const raw = portion(doc.text, unit);
  // Preview only. Refuse to invent a changed range when the surrounding text is not unique.
  for (const context of [part.prefix, part.suffix]) if (context && (raw.indexOf(context) < 0 || raw.indexOf(context) !== raw.lastIndexOf(context))) return;
  const start = part.prefix ? raw.indexOf(part.prefix) + part.prefix.length : 0;
  const end = part.suffix ? raw.indexOf(part.suffix) : raw.length;
  if (end <= start || raw.slice(start, end).includes("\n")) return;
  try { return anchorFor(doc, unit.start + start, unit.start + end); } catch { return; }
}

function refreshAnnotation(result: VerifiedTags, edit: TagEdit, passage: Passage, doc: TagDocument, options: Check) {
  const content = doc.content;
  if (!content) return;
  const old = passage.anchor;
  if (!options.editor) {
    const active = !passage.review && currentAnchor(content, old);
    if (active) result.active.set(passage.id, active);
    return;
  }
  const attached = !old.version.sourceId && content.version.sourceId && content.direct &&
    old.version.sourceSha256 === content.version.sourceSha256 && old.version.canonicalTextSha256 === content.version.canonicalTextSha256;
  const { active, candidate } = locate(content, attached ? { ...old, version: content.version } : old,
    options.trails?.get(pathKey(doc.identity.path)));
  if (active && !passage.review) {
    result.active.set(passage.id, active);
    if (!isDeepStrictEqual(old, active)) edit.data.passages.set(passage.id, { ...passage, anchor: active });
    return;
  }
  if (!passage.review) edit.data.passages.set(passage.id, { ...passage, review: true });
  const proposed = active ?? candidate ?? proposal(content, old);
  if (proposed) result.candidates.set(passage.id, proposed);
}

function inspect(result: VerifiedTags, edit: TagEdit, saved: TaggedDocument, items: Passage[], options: Check, doc: TagDocument) {
  try {
    if (doc.error?.code === "outside_project") throw doc.error;
    if (options.dirty?.(doc.physical)) throw new TagError("changed");
    if (documentFor(edit.data, doc.identity)?.id !== saved.id) throw new TagError("conflict");
    if (!sameTarget(saved, doc.identity)) {
      if (options.editor) edit.document(doc.identity);
      else throw new TagError("changed");
    }
  } catch (error) {
    result.issues.set(saved.id, problem(error));
    return;
  }
  result.loaded.set(saved.id, doc);
  for (const item of items) refreshAnnotation(result, edit, item, doc, options);
}

export async function verifyTags(root: string, options: Check = {}): Promise<VerifiedTags> {
  const data = options.data ?? readTags(root, options.editor ? "editor" : "readOnly");
  const edit = new TagEdit(data), files = options.files ?? new TagFiles(root);
  const result: VerifiedTags = {
    data, files, loaded: new Map(), issues: new Map(), active: new Map(), candidates: new Map(), fingerprint: "",
  };
  const grouped = new Map<string, Passage[]>();
  for (const passage of data.passages.values()) {
    const list = grouped.get(passage.documentId) ?? [];
    list.push(passage);
    grouped.set(passage.documentId, list);
  }
  const docs = [...data.documents.values()].filter(d => !options.ids || options.ids.has(d.id));
  // Bound concurrent file reads and share directory listings only for this pass. Apply in
  // stable order so an asynchronous result never changes a cursor or a review decision.
  await withProjectPathCache(async () => {
    for (let i = 0; i < docs.length; i += 8) {
      const rows = await Promise.all(docs.slice(i, i + 8).map(async saved => {
        const items = grouped.get(saved.id) ?? [];
        try {
          const doc = await files.resolve(saved, options.includeText || items.length > 0);
          return { saved, items, doc };
        } catch (error) { return { saved, error: problem(error) }; }
      }));
      for (const row of rows) {
        if (row.error) result.issues.set(row.saved.id, row.error);
        else inspect(result, edit, row.saved, row.items, options, row.doc);
      }
    }
  });
  const changes = edit.changes();
  if (options.editor && changes.length) {
    const token = await writeTags(root, data.token, changes, { automatic: true, validate: () => files.validate(), confirm: files.confirm });
    result.data = readTags(root, "editor");
    if (result.data.token !== token) throw new TagError("changed");
  } else {
    await files.validate();
    if (tagToken(root) !== data.token) throw new TagError("changed");
  }
  result.fingerprint = sha(JSON.stringify([result.data.token, [...result.loaded].map(([id, doc]) =>
    [id, doc.identity, doc.content?.version, doc.content?.mapHash, doc.error?.code]),
    [...result.issues].map(([id, error]) => [id, error.code]), [...result.active.keys()]]));
  return result;
}

export function requirePassages(state: VerifiedTags, ids: string[]) {
  if (!ids.length || ids.some(id => !state.active.has(id))) throw new TagError("changed");
}

/** An identified Explorer move is trusted only after the source disappeared, with matching bytes and no collision. */
export async function moveTags(root: string, moves: { from: string; to: string }[]) {
  const state = readTags(root, "editor"), files = new TagFiles(root), edit = new TagEdit(state);
  for (const { from, to } of moves) {
    for (const old of state.documents.values()) {
      const before = pathKey(from);
      if (pathKey(old.path) !== before && !pathKey(old.path).startsWith(before + "/")) continue;
      if (old.sourceId) continue; // A registered move is resolved only from the authoritative registry.
      const target = to + old.path.slice(from.length);
      if (markdown(old.path) !== markdown(target)) continue;
      const doc = await files.read(target, false);
      if (doc.identity.hash !== old.hash || doc.identity.sourceId ||
        [...state.documents.values()].some(d => d.id !== old.id && pathKey(d.path) === pathKey(target))) throw new TagError("conflict");
      if (pathKey(old.path) !== pathKey(target)) await files.absent(old.path);
      edit.data.documents.set(old.id, { ...old, path: doc.identity.path });
    }
  }
  return writeTags(root, state.token, edit.changes(), { automatic: true, validate: () => files.validate(), confirm: files.confirm });
}
