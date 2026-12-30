import type { DatabaseSync, StatementSync } from "node:sqlite";
import { checkedTarget, cleanName, emptyState, pathKey, TagError, validHash, validId,
  type Change, type DocumentIdentity, type Entity, type Link, type Part, type Passage,
  type Tag, type TaggedDocument, type TagState } from "./model.js";

const ddl = [
  "CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK (id=1), schema INTEGER NOT NULL CHECK(schema=1), project TEXT NOT NULL, revision INTEGER NOT NULL, token TEXT NOT NULL) STRICT",
  "CREATE TABLE documents (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, hash TEXT NOT NULL, source TEXT UNIQUE, version TEXT, prior TEXT) STRICT",
  "CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL, definition TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL) STRICT",
  "CREATE TABLE annotations (id TEXT PRIMARY KEY, document TEXT NOT NULL REFERENCES documents(id), created INTEGER NOT NULL, updated INTEGER NOT NULL, original TEXT NOT NULL, anchor TEXT NOT NULL, review INTEGER NOT NULL CHECK(review IN (0,1))) STRICT",
  "CREATE INDEX by_document ON annotations(document,review)",
  "CREATE TABLE annotation_locations (annotation TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL, part TEXT NOT NULL, PRIMARY KEY(annotation,ordinal)) STRICT",
  "CREATE TABLE annotation_segments (annotation TEXT NOT NULL, ordinal INTEGER NOT NULL, segment TEXT NOT NULL, PRIMARY KEY(annotation,ordinal), FOREIGN KEY(annotation,ordinal) REFERENCES annotation_locations(annotation,ordinal) ON DELETE CASCADE) STRICT",
  "CREATE TABLE memos (annotation TEXT PRIMARY KEY REFERENCES annotations(id) ON DELETE CASCADE, content TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL) STRICT",
  "CREATE TABLE document_tags (target TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, tag TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE, at INTEGER NOT NULL, actor TEXT NOT NULL, PRIMARY KEY(target,tag)) STRICT",
  "CREATE INDEX documents_for_tag ON document_tags(tag,target)",
  "CREATE TABLE annotation_tags (target TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE, tag TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE, at INTEGER NOT NULL, actor TEXT NOT NULL, PRIMARY KEY(target,tag)) STRICT",
  "CREATE INDEX annotations_for_tag ON annotation_tags(tag,target)",
  "CREATE TABLE history (id INTEGER PRIMARY KEY, created INTEGER NOT NULL, applied INTEGER NOT NULL CHECK(applied IN (0,1)), actor TEXT NOT NULL, changes TEXT NOT NULL) STRICT",
];

export function initialize(db: DatabaseSync, project: string) {
  for (const statement of ddl) db.exec(statement);
  db.prepare("INSERT INTO metadata VALUES(1,1,?,0,'')").run(project);
}

function intact(assertion: unknown): asserts assertion {
  if (!assertion) throw new TagError("recovery_required");
}

export function identity(db: DatabaseSync, project: string, initializing = false) {
  const value = db.prepare("SELECT * FROM metadata WHERE id=1").get();
  if (value && value.project !== project) throw new TagError("outside_project");
  intact(value?.schema === 1 && typeof value.token === "string"
    && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
    && (initializing ? value.revision === 0 && value.token === "" : value.revision !== 0 && validId(value.token)));
  return { token: value.token, revision: Number(value.revision) };
}

export function integrity(db: DatabaseSync, project: string) {
  const objects = db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL").all();
  intact(objects.length === ddl.length && ddl.every(sql => objects.some(item => item.sql === sql)));
  const metadata = identity(db, project);
  intact(db.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok" &&
    !db.prepare("PRAGMA foreign_key_check").get());
  return metadata;
}

const stamp = (v: number) => Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown, limit: number) => typeof v === "string" && v.length <= limit && !v.includes("\0");
function checkIdentity(doc: DocumentIdentity) {
  intact(checkedTarget(doc.path) === doc.path && validHash(doc.hash)
    && (!doc.sourceId && !doc.versionId || !!doc.sourceId && text(doc.sourceId, 128) && /^v[1-9]\d*$/.test(doc.versionId ?? "")));
}
function checkPart(part: Part) {
  intact([part.start, part.end, part.line, part.column, part.endLine, part.endColumn, part.relativeStart].every(stamp)
    && part.end > part.start && part.line > 0 && part.endLine >= part.line && part.column > 0 && part.endColumn > 0
    && (part.join === undefined || text(part.join, 64_000) && !part.join.trim())
    && text(part.text, 64_000) && part.text.length === part.end - part.start && validHash(part.unitHash)
    && text(part.unit, 4096) && text(part.prefix, 256) && text(part.suffix, 256) && [1, 2].includes(part.occurrences)
    && text(part.location, 4096) && text(part.kind, 128) && text(part.origin, 128)
    && Array.isArray(part.caveats) && part.caveats.every(c => text(c, 1024))
    && (!part.searchUnits || Array.isArray(part.searchUnits) && part.searchUnits.every(t => text(t, 64_000))));
  if (part.segment) {
    const s = part.segment;
    intact(text(s.provider, 32) && [s.piece, s.id, s.startMs, s.endMs].every(stamp) && s.endMs > s.startMs
      && (s.speaker === undefined || text(s.speaker, 256)));
  }
}
function checkLinks(links: Link[]) {
  intact(Array.isArray(links) && new Set(links.map(l => l.tagId)).size === links.length
    && links.every(link => validId(link.tagId) && stamp(link.at)));
}

export function checkEntity(table: Change["table"], value: Entity) {
  intact(value && validId(value.id));
  if (table === "documents") {
    const d = value as TaggedDocument;
    checkIdentity(d);
    checkLinks(d.links);
    if (d.convertedFrom) checkIdentity(d.convertedFrom);
  } else if (table === "tags") {
    const t = value as Tag;
    intact(cleanName(t.name) === t.name && /^#[a-f0-9]{6}$/i.test(t.color) && text(t.definition, 2000)
      && stamp(t.created) && stamp(t.updated));
  } else {
    const p = value as Passage, a = p.anchor;
    intact(validId(p.documentId) && stamp(p.created) && stamp(p.updated) && text(p.original, 64_000) && a
      && text(a.text, 64_000) && a.text.trim() && ["text", "row", "description", "alternative", "uncertain"].includes(a.kind)
      && stamp(a.start) && stamp(a.end) && a.end > a.start && validHash(a.version?.sourceSha256)
      && validHash(a.version.canonicalTextSha256) && (!a.mapHash || validHash(a.mapHash))
      && Array.isArray(a.parts) && a.parts.length && a.parts.length <= 2_000
      && (p.review === true || p.review === undefined));
    intact(a.parts[0]!.start === a.start && a.parts.at(-1)!.end === a.end);
    intact(a.parts[0]!.join === undefined && a.parts.map(part => (part.join ?? "") + part.text).join("") === a.text);
    let end = 0;
    for (const part of a.parts) {
      checkPart(part);
      intact(part.start >= end);
      end = part.end;
    }
    checkLinks(p.links);
    if (p.note) intact(text(p.note.text, 16_000) && stamp(p.note.created) && stamp(p.note.updated));
  }
}

export function readRows(db: DatabaseSync, project: string): TagState {
  const data: TagState = { ...emptyState(), ...identity(db, project) };
  const paths = new Set<string>();
  for (const row of db.prepare("SELECT * FROM documents").all()) {
    const doc: TaggedDocument = { id: String(row.id), path: String(row.path), hash: String(row.hash), links: [],
      ...(row.source !== null ? { sourceId: String(row.source), versionId: String(row.version) } : {}),
      ...(row.prior ? { convertedFrom: JSON.parse(String(row.prior)) } : {}) };
    const key = pathKey(doc.path);
    intact(!paths.has(key));
    paths.add(key);
    data.documents.set(doc.id, doc);
  }
  for (const row of db.prepare("SELECT * FROM tags").all()) {
    const tag = { ...row } as unknown as Tag;
    checkEntity("tags", tag);
    data.tags.set(tag.id, tag);
  }
  for (const row of db.prepare("SELECT * FROM annotations").all()) {
    data.passages.set(String(row.id), { id: String(row.id), documentId: String(row.document),
      created: Number(row.created), updated: Number(row.updated), original: String(row.original),
      anchor: { ...JSON.parse(String(row.anchor)), parts: [] }, ...(row.review ? { review: true as const } : {}), links: [] });
  }
  for (const row of db.prepare("SELECT * FROM annotation_locations ORDER BY annotation,ordinal").all()) {
    const passage = data.passages.get(String(row.annotation));
    intact(passage && row.ordinal === passage.anchor.parts.length);
    passage.anchor.parts.push(JSON.parse(String(row.part)));
  }
  for (const row of db.prepare("SELECT * FROM annotation_segments").all()) {
    const part = data.passages.get(String(row.annotation))?.anchor.parts[Number(row.ordinal)];
    intact(part);
    part.segment = JSON.parse(String(row.segment));
  }
  for (const row of db.prepare("SELECT * FROM memos").all()) {
    const passage = data.passages.get(String(row.annotation));
    intact(passage);
    passage.note = { text: String(row.content), created: Number(row.created), updated: Number(row.updated) };
  }
  for (const table of ["documents", "passages"] as const) {
    const rows = table === "documents" ? "document_tags" : "annotation_tags";
    for (const row of db.prepare("SELECT * FROM " + rows + " ORDER BY at,tag").all()) {
      const item = data[table].get(String(row.target));
      intact(item && data.tags.has(String(row.tag)) && row.actor === "user");
      item.links.push({ tagId: String(row.tag), at: Number(row.at) });
    }
    for (const item of data[table].values()) checkEntity(table, item);
  }
  data.canUndo = !!db.prepare("SELECT 1 FROM history WHERE applied=1 LIMIT 1").get();
  data.canRedo = !!db.prepare("SELECT 1 FROM history WHERE applied=0 LIMIT 1").get();
  return data;
}

/** Only changed rows are written. Parent rows precede inserts and follow dependent deletes. */
export function writeRows(db: DatabaseSync, edits: Change[]) {
  const prepared = new Map<string, StatementSync>();
  function statement(sql: string): StatementSync {
    if (!prepared.has(sql)) prepared.set(sql, db.prepare(sql));
    return prepared.get(sql)!;
  }
  for (const edit of edits) {
    if (edit.after) {
      intact(edit.id === edit.after.id);
      checkEntity(edit.table, edit.after);
    }
  }
  for (const table of ["passages", "documents", "tags"] as const) {
    const rows = table === "passages" ? "annotations" : table;
    for (const edit of edits) if (edit.table === table && !edit.after)
      statement("DELETE FROM " + rows + " WHERE id=?").run(edit.id);
  }
  for (const { table, after } of edits) {
    if (!after) continue;
    if (table === "tags") {
      const t = after as Tag;
      statement("INSERT INTO tags VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,definition=excluded.definition,updated=excluded.updated")
        .run(t.id, t.name, t.color, t.definition, t.created, t.updated);
    }
    if (table === "documents") {
      const d = after as TaggedDocument;
      statement("INSERT INTO documents VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,hash=excluded.hash,source=excluded.source,version=excluded.version,prior=excluded.prior")
        .run(d.id, d.path, d.hash, d.sourceId ?? null, d.versionId ?? null, d.convertedFrom ? JSON.stringify(d.convertedFrom) : null);
    }
  }
  for (const { table, before, after } of edits) {
    if (!after || table === "tags") continue;
    if (table === "passages") {
      const p = after as Passage, previous = before as Passage | undefined;
      const { parts, ...anchor } = p.anchor;
      statement("INSERT INTO annotations VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document,updated=excluded.updated,anchor=excluded.anchor,review=excluded.review")
        .run(p.id, p.documentId, p.created, p.updated, p.original, JSON.stringify(anchor), Number(!!p.review));
      if (previous?.anchor.parts !== parts) {
        statement("DELETE FROM annotation_locations WHERE annotation=?").run(p.id);
        parts.forEach(({ segment, ...part }, i) => {
          statement("INSERT INTO annotation_locations VALUES(?,?,?)").run(p.id, i, JSON.stringify(part));
          if (segment) statement("INSERT INTO annotation_segments VALUES(?,?,?)").run(p.id, i, JSON.stringify(segment));
        });
      }
      if (previous?.note !== p.note) {
        statement("DELETE FROM memos WHERE annotation=?").run(p.id);
        if (p.note) statement("INSERT INTO memos VALUES(?,?,?,?)").run(p.id, p.note.text, p.note.created, p.note.updated);
      }
    }
    const target = after as Passage | TaggedDocument;
    const old = (before as typeof target | undefined)?.links ?? [];
    const rows = table === "documents" ? "document_tags" : "annotation_tags";
    const ids = new Map(target.links.map(link => [link.tagId, link.at]));
    for (const link of old) if (ids.get(link.tagId) !== link.at)
      statement("DELETE FROM " + rows + " WHERE target=? AND tag=?").run(target.id, link.tagId);
    const prev = new Map(old.map(link => [link.tagId, link.at]));
    for (const link of target.links) if (prev.get(link.tagId) !== link.at)
      statement("INSERT INTO " + rows + " VALUES(?,?,?,'user')").run(target.id, link.tagId, link.at);
  }
}
