import { added, searchable } from "./content.js";
import { validateToolArguments } from "../mcp/argumentValidation.js";
import { ProjectBoundary } from "../shared/projectBoundary.js";
import { responseFitsBudget } from "../shared/responseBudget.js";
import { tagListProperties, taggedProperties, type TagOperation, type TagQuery } from "../shared/taggingQuery.js";
import { readProjectIdentity } from "../usage/projectIdentity.js";
import { mappedSourceLink } from "../sources/sourceText.js";
import { eligibility, type TagDocument } from "./files.js";
import { filterTags, orderedTags, sha, TagError, type Anchor, type Link, type Passage, type TagState } from "./model.js";
import { passageSearchKey, tagSearchKey } from "./panelContract.js";
import { verifyTags, visibleTags, type VerifiedTags } from "./review.js";
import { readTags } from "./store.js";

class QueryError extends Error {
  readonly publicMessage = true;
  constructor(readonly code: string, message: string) { super(message); }
}

function invalid(): never {
  throw new QueryError("invalid_tool_request", "Choose the requested tag names or IDs and scope. Ask for clarification if the selection is unknown.");
}

function checkedRequest(operation: TagOperation, raw: unknown): TagQuery {
  const list = operation === "list_tags";
  validateToolArguments({ type: "object", properties: list ? tagListProperties : taggedProperties,
    required: list ? [] : ["scope"], additionalProperties: false }, raw);
  const q = raw as TagQuery;
  if (list) {
    if (q.prefix !== undefined && !tagSearchKey(q.prefix)) invalid();
    return q;
  }
  if (q.highlights_only && (q.scope !== "passages" || q.passage_tags || q.passage_match)) invalid();
  if (q.scope === "documents" && (q.passage_tags || q.passage_ids || q.passage_match || q.contains || q.include_agent_additions || q.include_notes)) invalid();
  if (q.contains && !passageSearchKey(q.contains) || q.document_match && !q.document_tags || q.passage_match && !q.passage_tags) invalid();
  const filter = q.document_tags || q.document_ids || q.passage_tags || q.passage_ids || q.contains || q.highlights_only;
  if (!!q.all_tagged === !!filter) invalid();
  return q;
}

function tags(data: TagState, values?: string[]) {
  return values?.map(value => {
    const found = [...data.tags.values()].filter(tag => tag.id === value || tag.name === value.normalize("NFC").trim());
    if (found.length !== 1) throw new QueryError("tag_selection_unknown", "Choose an exact tag name or ID from editorlm_list_tags.");
    return found[0]!.id;
  });
}

function matches(links: Link[], ids: string[] | undefined, mode = "any") {
  if (!ids) return true;
  const direct = new Set(links.map(l => l.tagId));
  return mode === "any" ? ids.some(id => direct.has(id)) : ids.every(id => direct.has(id));
}


/** Whitelist public fields. No surrounding text, storage data or reviewer notes by default. */
function evidence(project: string | undefined, doc: TagDocument, p: Passage, a: Anchor, includeNote?: boolean) {
  const source = doc.identity.path, role = eligibility(source);
  const quote = a.kind === "text" && role === "source";
  const locations = a.parts.map(part => {
    const entry = doc.canonical?.entries.find(e => e.sourceLocation === part.location && e.parsedTextLineStart <= part.line
      && e.parsedTextLineEnd >= part.endLine && (e.kind === part.kind || part.segment !== undefined && part.segment.id === e.segmentId));
    const link = entry && a.version.sourceId ? mappedSourceLink(project, source, a.version, entry, part.line, doc.canonical?.slideCount) : source;
    return { location: part.location, link, kind: part.kind, origin: part.origin, caveats: part.caveats,
      canonicalPosition: { line: part.line, column: part.column, endLine: part.endLine, endColumnExclusive: part.endColumn },
      ...(part.segment ? { segment: { ...part.segment, speaker: part.segment.speaker ?? null, precision: "segment" } } : {}) };
  });
  return { id: p.id, documentId: p.documentId, path: source, role, version: a.version, mapHash: a.mapHash, kind: a.kind,
    tagIds: p.links.map(l => l.tagId), locations,
    ...(quote ? { quote: a.text } : { text: a.text }),
    ...(includeNote && p.note ? { userNote: p.note.text } : {}) };
}

function sorted(state: VerifiedTags) {
  return [...state.data.passages.values()].sort((a, b) => {
    const aPath = state.data.documents.get(a.documentId)!.path, bPath = state.data.documents.get(b.documentId)!.path;
    return aPath.localeCompare(bPath, "he") || a.anchor.start - b.anchor.start || a.id.localeCompare(b.id);
  });
}

type Result = Record<string, unknown>;
function listRows(state: VerifiedTags, query: TagQuery) {
  const selected = filterTags(orderedTags(state.data), query.prefix ?? "");
  const rows = new Map(selected.map(({ id, name, definition, color }) => [id, {
    id, name, definition, color, documents: 0, passages: 0, additions: 0, pending: 0, uncertain: 0, containing: new Set<string>(),
  }]));
  for (const doc of state.data.documents.values()) {
    if (!state.loaded.has(doc.id)) continue;
    for (const link of doc.links) {
      const row = rows.get(link.tagId);
      if (row) row.documents++;
    }
  }
  for (const p of state.data.passages.values()) {
    const active = state.active.get(p.id);
    for (const link of p.links) {
      const row = rows.get(link.tagId);
      if (!row) continue;
      if (!active) row.pending++;
      else if (added(active)) row.additions++;
      else if (active.kind === "uncertain") row.uncertain++;
      else { row.passages++; row.containing.add(p.documentId); }
    }
  }
  return [...rows.values()].map(({ containing, ...row }) => ({ ...row, containingDocuments: containing.size }));
}

function search(state: VerifiedTags, q: TagQuery, selected: Set<string>, filter: (p: Passage) => boolean, project?: string) {
  const matches: Result[] = [], additions: Result[] = [], excluded: Result[] = [], empty: Result[] = [];
  const visible = new Set<string>(), count = new Set<string>();
  const needle = passageSearchKey(q.contains ?? "");
  let pending = 0, uncertain = 0;
  for (const p of sorted(state)) {
    if (!selected.has(p.documentId) || !filter(p)) continue;
    const a = state.active.get(p.id);
    if (!a) { pending++; continue; }
    if (a.kind === "uncertain") { uncertain++; continue; }
    if (added(a) && !q.include_agent_additions || needle && !searchable(a).some(value => passageSearchKey(value).includes(needle))) continue;
    visible.add(p.documentId);
    if (!added(a)) count.add(p.documentId);
    if (q.scope === "passages") {
      const result = evidence(project, state.loaded.get(p.documentId)!, p, a, q.include_notes);
      if (added(a)) additions.push(result);
      else matches.push(result);
    }
  }
  for (const doc of state.data.documents.values()) {
    if (!selected.has(doc.id)) continue;
    const current = state.loaded.get(doc.id);
    const item = { id: doc.id, path: doc.path, role: eligibility(doc.path), tagIds: doc.links.map(l => l.tagId) };
    if (!current) excluded.push({ id: doc.id, reason: state.issues.get(doc.id)?.code ?? "unavailable" });
    else if (q.scope === "documents") matches.push({ ...item, hash: current.identity.hash, sourceId: doc.sourceId,
      versionId: doc.versionId, textAvailable: !!current.content?.units.length });
    else if (q.document_ids || q.document_tags) {
      if (!current.content?.units.length) excluded.push({ id: doc.id, reason: current.error?.code ?? "unmapped" });
      else if (!visible.has(doc.id)) empty.push({ id: doc.id, reason: "no_matching_tagged_passages" });
    }
  }
  return {
    info: { count: matches.length, agentAdditions: additions.length, containingDocuments: count.size,
      pendingReview: pending, uncertain, excludedDocuments: excluded.length, documentsWithoutMatches: empty.length },
    rows: [matches, additions, excluded, empty].flatMap((part, i) => part.map(row => ({
      group: ["matches", "agent_additions", "excluded", "without_matches"][i]!, row,
    }))),
  };
}

function page<T>(rows: T[], info: Result, version: string, query: TagQuery) {
  const [key, at, chunk] = query.cursor?.split(".") ?? [version, "0", "0"];
  const offset = Number(at), start = Number(chunk ?? "0");
  if (key !== version || !Number.isSafeInteger(offset) || offset < 0 || query.cursor && offset >= rows.length ||
    !Number.isSafeInteger(start) || start < 0 || query.cursor && !/^[a-f0-9]{64}\.\d+(?:\.\d+)?$/.test(query.cursor)) {
    throw new QueryError("tag_selection_changed", "The selection changed. Restart the requested query without its cursor.");
  }
  const next = (index: number, position = 0) => index < rows.length ? version + "." + index + (position ? "." + position : "") : null;
  const envelope = { ...info, version, totalRecords: rows.length };
  let length = Math.min(query.limit ?? 25, rows.length - offset);
  while (!start) {
    const reply = { ...envelope, records: rows.slice(offset, offset + length), nextCursor: next(offset + length) };
    if (responseFitsBudget(reply)) return reply;
    if (length <= 1) break;
    length = Math.floor(length / 2);
  }
  // Serialize a large single record losslessly. Never mark an incomplete fragment as a quote.
  const raw = JSON.stringify(rows[offset]);
  if (!raw || start >= raw.length || /[\udc00-\udfff]/.test(raw[start]!)) invalid();
  let end = Math.min(start + 8192, raw.length);
  for (;;) {
    if (/[\udc00-\udfff]/.test(raw[end] ?? "")) end--;
    const reply = { ...envelope, recordFragment: { index: offset, start, end, complete: end === raw.length, json: raw.slice(start, end) },
      nextCursor: end === raw.length ? next(offset + 1) : next(offset, end) };
    if (responseFitsBudget(reply)) return reply;
    if (end <= start + 2) invalid();
    end = start + Math.floor((end - start) / 2);
  }
}

export async function readTagQuery(root: string, operation: TagOperation, request: unknown, dirty?: (file: string) => boolean) {
  const query = checkedRequest(operation, request);
  try {
    const data = readTags(root);
    const docTags = tags(data, query.document_tags), passageTags = tags(data, query.passage_tags);
    if (query.document_ids?.some(id => !data.documents.has(id)) || query.passage_ids?.some(id => !data.passages.has(id))) invalid();
    const relevant = (passage: Passage) => (!query.passage_ids || query.passage_ids.includes(passage.id))
      && (!query.highlights_only || !passage.links.length)
      && (!query.all_tagged || !!passage.links.length)
      && matches(passage.links, passageTags, query.passage_match);
    const narrowed = query.passage_ids || passageTags || query.highlights_only || query.scope === "passages" && query.all_tagged;
    const withPassages = new Set([...data.passages.values()].filter(relevant).map(p => p.documentId));
    const selected = new Set([...data.documents.values()].filter(d =>
      (!query.document_ids || query.document_ids.includes(d.id)) && matches(d.links, docTags, query.document_match)
      && (!narrowed || withPassages.has(d.id) || !!query.document_ids || !!docTags)
      && (!query.all_tagged || query.scope !== "documents" || !!d.links.length)).map(d => d.id));
    const explicit = new Set([...(query.document_ids ?? []), ...(query.passage_ids ?? []).map(id => data.passages.get(id)!.documentId)]);
    // Contradictory filters must not turn ID validation into a way to probe a hidden
    // document. Check only parent directory names when its content is not requested.
    const boundary = new ProjectBoundary(root);
    for (const id of explicit) if (!selected.has(id) && await boundary.excludes(data.documents.get(id)!.path)) invalid();
    const verified = await verifyTags(root, { data, ids: selected, includeText: operation === "find_tagged", dirty });
    const state = { ...verified, data: visibleTags(verified) };
    for (const id of explicit) if (verified.issues.get(id)?.code === "outside_project") invalid();
    const { cursor, ...filters } = query;
    const version = sha(JSON.stringify([operation, state.fingerprint, Object.entries(filters).sort(([a], [b]) => a.localeCompare(b))]));
    if (operation === "list_tags") {
      const rows = listRows(state, query);
      return page(rows, { count: rows.length, excludedDocuments: state.data.documents.size - state.loaded.size }, version, query);
    }
    const result = search(state, query, selected, relevant, data.token ? readProjectIdentity(root).id : undefined);
    return page(result.rows, result.info, version, query);
  } catch (error) {
    if (error instanceof QueryError) throw error;
    if (error instanceof TagError && ["changed", "busy"].includes(error.code)) {
      throw new QueryError("tag_selection_changed", "The selection changed or is temporarily busy. Retry without a cursor.");
    }
    throw new QueryError("recovery_required", "Saved tags are unavailable. Open Tags in EditorLM to check recovery. No counts can be inferred.");
  }
}
