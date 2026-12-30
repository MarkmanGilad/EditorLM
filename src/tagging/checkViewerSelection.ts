import type { TagDocument } from "./files.js";
import { TagError, type Anchor, type Part } from "./model.js";
import type { ViewerFragment } from "./viewerContract.js";

function check(value: unknown): asserts value {
  if (!value) throw new TagError("unmapped");
}
const index = (n: number) => Number.isSafeInteger(n) && n >= 0;

function shape(fragment: ViewerFragment, part: Part) {
  check(index(fragment.start) && index(fragment.end) && fragment.start >= part.start &&
    fragment.end > fragment.start && fragment.end <= part.end);
  if (fragment.kind === "pdf") {
    check(index(fragment.page) && fragment.page > 0 && part.location === "page[" + fragment.page + "]" &&
      fragment.basis === "pdf-user-space" && Array.isArray(fragment.quads) && fragment.quads.length > 0 &&
      fragment.quads.length <= 4096 && fragment.quads.every(q => Array.isArray(q) && q.length === 8 && q.every(Number.isFinite)));
    return fragment.quads.length;
  }
  check(fragment.kind === "docx" && typeof fragment.sourcePart === "string" &&
    /^word\/(?:document|(?:header|footer)\d+|footnotes|endnotes)\.xml$/.test(fragment.sourcePart)
    && typeof fragment.elementId === "string" && /^docx-[0-9a-f]{64}$/.test(fragment.elementId)
    && typeof fragment.structuralPath === "string" && fragment.structuralPath.length > 0
    && fragment.structuralPath.length < 4096 && !/[\0\r\n]/.test(fragment.structuralPath)
    && index(fragment.from) && index(fragment.to) && fragment.from < fragment.to);
  return 0;
}

/** Check temporary viewer evidence against this operation's canonical map.
 * Only the text anchor is returned to the editor. Display evidence is never persisted.
 */
export function checkViewerSelection(doc: TagDocument, a: Anchor, input?: ViewerFragment[]) {
  if (input === undefined) return;
  check(Array.isArray(input) && input.length <= 512 && doc.content && doc.canonical && a.kind === "text");
  const pos = doc.content.positions;
  let endOfLast = 0, quads = 0;
  for (const item of input) {
    check(item && item.start >= endOfLast);
    endOfLast = item.end;
    const start = pos.normalizedOffset(item.start), end = pos.normalizedOffset(item.end);
    const part = a.parts.find(p => start >= p.start && end <= p.end);
    check(part);
    quads += shape({ ...item, start, end }, part);
    check(quads <= 4096);
    const entries = doc.canonical.entries.filter(entry => entry.sourceLocation === part.location && entry.kind === part.kind
      && entry.parsedTextLineStart <= part.line && entry.parsedTextLineEnd >= part.endLine);
    const entry = entries[0];
    check(entries.length === 1 && entry);
    if (item.kind === "pdf") {
      check(/\.pdf$/i.test(doc.identity.path) && (entry.pageNumber === undefined || entry.pageNumber === item.page));
    } else {
      check(/\.docx$/i.test(doc.identity.path) && entry.sourcePart === item.sourcePart &&
        entry.elementId === item.elementId && entry.structuralPath === item.structuralPath);
      const base = entry.parsedTextLineStart === 1 ? 0 : pos.rawOffset(pos.line(entry.parsedTextLineStart));
      check(item.from === item.start - base && item.to === item.end - base);
    }
  }
}
