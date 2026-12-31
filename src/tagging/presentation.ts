import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { clockRange } from "../transcription/transcriptModel.js";
import { getInterfaceLocale, type InterfaceLocale } from "../ui/interfaceLocale.js";
import { eligibility, problem, type TagDocument } from "./files.js";
import { orderedTags, sameSelection, sha, TagError, type Anchor, type Passage, type TagProblem } from "./model.js";
import type { PanelState } from "./panelContract.js";
import { searchable } from "./content.js";
import { ProjectBoundary } from "../shared/projectBoundary.js";
import { visibleTags, type VerifiedTags } from "./review.js";
import { tagToken } from "./store.js";

export const tr = (he: string, en: string, locale = getInterfaceLocale()) => locale === "he" ? he : en;

const problems: Record<TagProblem, [string, string]> = {
  invalid: ["יש לבחור טקסט או להזין ערך תקין.", "Select text or enter a valid value."],
  duplicate: ["כבר קיימת תגית בשם הזה.", "This tag name is already in use."],
  changed: ["המסמך, הבחירה או התיוג השתנו. יש לרענן ולנסות שוב.", "The file, selection or tags changed. Refresh and try again."],
  outside_project: ["בחרו קובץ מקומי בפרויקט הפתוח.", "Choose a local file in the open project."],
  missing: ["המסמך אינו זמין במיקומו השמור.", "The saved document could not be located."],
  unavailable: ["אין כרגע טקסט מאומת לסימון. אפשר לתייג את המסמך כולו.", "No verified text is available yet. You can tag the whole document."],
  unmapped: ["חסר מיפוי לחלק מהבחירה. נסו לסמן טווח מצומצם יותר.", "Part of the selection is unmapped. Select a shorter range."],
  mixed: ["בחרו בנפרד את מילות המקור ואת תוספות הסוכן.", "Select source words and agent additions separately."],
  technical: ["הבחירה כוללת כיתוב עזר. סמנו רק את התוכן הרצוי.", "The selection includes generated labels. Select the content only."],
  reading_order: ["סדר הקריאה באזור שסומן אינו ודאי. בדקו את המקור.", "The reading order is unreliable here. Check the original."],
  recovery_required: ["לא ניתן לקרוא בבטחה את התיוגים. שמרו את המסד הקיים ובדקו את אפשרויות השחזור.", "Tags cannot be read safely. Preserve the database and check recovery options."],
  disk_full: ["אין מספיק מקום לשמירת התיוגים. פנו מקום בכונן ונסו שוב.", "There is not enough space to save tags. Free up disk space and try again."],
  busy: ["התיוגים בשימוש כרגע. נסו שוב בעוד רגע.", "Tags are busy. Please retry shortly."],
  conflict: ["נמצאו נתונים סותרים. אל תמחקו עותקים לפני בירור.", "Conflicting records were found. Preserve all copies for review."],
  too_large: ["הבחירה גדולה מדי. פצלו אותה ונסו שוב.", "The selection is too large. Try smaller groups."],
};
export function explanation(error: unknown) { return tr(...problems[problem(error).code]); }

const qualifiers: Record<string, [string, string]> = {
  ocr: ["זיהוי תווים", "OCR"], pending_review: ["ממתין לבדיקה חזותית", "Pending visual review"],
  unresolved: ["נדרשת בדיקה", "Unresolved review"], corrected: ["נוסח מתוקן", "Corrected text"],
  visual_transcription: ["תעתיק חזותי", "Visual transcription"], speaker_notes: ["הערות מציג", "Speaker notes"],
  conditional: ["תוכן מותנה", "Conditional content"], stored_label: ["כיתוב שנשמר באובייקט", "Stored object label"],
  uncertain: ["מקור הנוסח אינו ודאי", "Uncertain wording"], row_only: ["נתוני שורה, ללא זיהוי תא", "Row data, no cell location"],
  formula: ["נוסחה ללא תוצאה מחושבת", "Formula without computed result"], limitations: ["תוצאה חלופית עם מגבלות", "Alternative result with qualifications"],
  cached: ["ערכים שמורים בלבד", "Cached values only"], segment_time: ["הזמן מתייחס למקטע כולו", "Time refers to the entire segment"],
  unknown_speaker: ["דובר לא מזוהה", "Unknown speaker"],
};

export function caveat(a: Anchor, source: string) {
  const kinds = new Set(a.parts.flatMap(p => p.caveats));
  const labels = [...kinds].flatMap(key => Object.hasOwn(qualifiers, key) ? [tr(...qualifiers[key]!)] : []);
  if (eligibility(source) !== "source") labels.unshift(tr("מסמך עבודה או דוגמה", "Work document or example"));
  if (a.kind === "description") labels.unshift(tr("תיאור של הסוכן", "Agent description"));
  if (a.kind === "alternative") labels.unshift(tr("תוצאה של הסוכן", "Agent result"));
  return labels.join(" · ");
}

// The original location stays intact in the map, JSON and agent responses.
// Translate only known paths, never an opaque identifier or user-provided sheet name.
const wordParts: Record<string, [string, string]> = {
  paragraph: ["פסקה", "Paragraph"], table: ["טבלה", "Table"], row: ["שורה", "Row"],
  cell: ["תא", "Cell"], visual: ["איור", "Figure"], textbox: ["תיבת טקסט", "Text box"], label: ["תווית", "Label"],
};

function address(location: string) {
  const page = /^page\[(\d+)\]$/.exec(location);
  if (page) return tr("עמוד ", "Page ") + page[1];
  const slide = /^slide\[(\d+)\](.*)$/.exec(location);
  if (slide) return tr("שקופית ", "Slide ") + slide[1] + (slide[2] ? " · " + slide[2]!.replace(/^\//, "") : "");
  const line = /^line\[(\d+(?:-\d+)?)\]$/.exec(location);
  if (line) return tr("שורה ", "Line ") + line[1];
  const row = /^(?:sheet\[(.*)\]\/)?row\[(\d+)\]$/.exec(location);
  if (row) return (row[1] ? row[1] + " · " : "") + tr("שורה ", "Row ") + row[2];
  const sheet = /^sheet\[(.*)\]$/.exec(location);
  if (sheet) return tr("גיליון ", "Sheet ") + sheet[1];
  if (/^(?:paragraph|table|visual|textbox)\[/.test(location)) {
    const result: string[] = [];
    for (const step of location.split("/")) {
      const match = /^([a-z]+)\[(\d+)\]$/.exec(step);
      if (!match || !Object.hasOwn(wordParts, match[1])) return location;
      result.push(tr(...wordParts[match[1]]!) + " " + match[2]);
    }
    return result.join(" · ");
  }
  return location;
}

export function locationOf(a: Anchor) {
  return [...new Set(a.parts.map(p => p.segment ? clockRange(p.segment) + " · " +
    (p.segment.speaker ?? tr("דובר לא מזוהה", "Unknown speaker")) : address(p.location)))].join(" · ");
}

export function reference(a: Anchor, file: string) {
  const words = a.kind === "text" && eligibility(file) === "source" ? "“" + a.text + "”" : a.text;
  return words + "\n" + [file, locationOf(a), caveat(a, file)].filter(Boolean).join(" · ");
}

export function slideNumber(doc: TagDocument, anchor: Anchor) {
  const first = anchor.parts[0]!;
  const e = doc.canonical?.entries.find(item => item.sourceLocation === first.location && item.unitKind === "slide"
    && item.parsedTextLineStart <= first.line && item.parsedTextLineEnd >= first.endLine);
  if (Number.isSafeInteger(e?.unitIndex) && e!.unitIndex >= 1 && e!.unitIndex <= (doc.canonical?.slideCount ?? 0)) return Number(e!.unitIndex);
}

export function canOpenOriginal(doc: TagDocument, anchor: Anchor) {
  return /\.(?:pdf|docx)$/i.test(doc.identity.path) || !!anchor.parts[0]?.segment
    || /\.pptx$/i.test(doc.identity.path) && !!slideNumber(doc, anchor);
}

export function sortedPassages(items: Iterable<Passage>) {
  return [...items].sort((a, b) => a.anchor.start - b.anchor.start || a.anchor.end - b.anchor.end || a.id.localeCompare(b.id));
}

// TagEdit replaces a passage on every edit, including note or anchor changes.
// Reuse only its opaque digest, after the fresh verification matched that
// exact selection. Neither tag links nor their timestamps identify a target.
const selectionKeys = new WeakMap<Passage, string>();
function selectionKey(p: Passage, a: Anchor) {
  const matches = sameSelection(p.anchor, a);
  const cached = matches && selectionKeys.get(p);
  if (cached) return cached;
  const v = a.version;
  const key = sha(JSON.stringify([p.documentId, v.sourceId, v.versionId, v.sourceSha256, v.canonicalRevision,
    v.canonicalTextSha256, a.mapHash, a.kind, a.start, a.end, a.text, p.note?.text,
    a.parts.map(part => [part.unit, part.start, part.end])]));
  if (matches) selectionKeys.set(p, key);
  return key;
}

/** Ephemeral view projection. Only editor-side trusted code can make this model. */
export function panel(state: VerifiedTags, scopeId: string, currentDocumentId?: string,
  quickTagName?: string, highlightsVisible = true, locale: InterfaceLocale = getInterfaceLocale()): PanelState {
  const { issues, loaded, active, candidates } = state;
  const data = visibleTags(state);
  if (currentDocumentId && !data.documents.has(currentDocumentId)) currentDocumentId = undefined;
  const documents = [...data.documents.values()].sort((a, b) => a.path.localeCompare(b.path, locale));
  const grouped = new Map<string, Passage[]>();
  for (const item of data.passages.values()) {
    const rows = grouped.get(item.documentId) ?? [];
    rows.push(item);
    grouped.set(item.documentId, rows);
  }
  return {
    locale, scopeId, token: state.fingerprint, currentDocumentId, quickTagName, highlightsVisible,
    tags: orderedTags(data).map(({ id, name, definition, color }) => ({ id, name, definition, color })),
    documents: documents.map(d => ({ id: d.id, path: d.path, tagIds: d.links.map(l => l.tagId),
      selectionKey: sha(JSON.stringify([d.path, d.hash, d.sourceId, d.versionId])),
      ...(issues.has(d.id) ? { issue: explanation(issues.get(d.id)) } : {}) })),
    passages: documents.flatMap(d => sortedPassages(grouped.get(d.id) ?? []).map(p => {
      const doc = loaded.get(d.id), a = active.get(p.id) ?? p.anchor;
      const reason = issues.get(d.id) ?? doc?.error;
      const candidate = candidates.get(p.id);
      return {
        id: p.id, documentId: d.id, tagIds: p.links.map(l => l.tagId), kind: a.kind, text: a.text,
        selectionKey: selectionKey(p, a),
        location: locationOf(a), caveat: caveat(a, d.path), before: a.parts[0]!.prefix, after: a.parts.at(-1)!.suffix,
        note: p.note?.text ?? "", searchUnits: active.has(p.id) ? searchable(a) : [],
        canOpenOriginal: !!doc && active.has(p.id) && canOpenOriginal(doc, a),
        ...(!active.has(p.id) ? { review: { reason: reason ? explanation(reason) : tr("דרוש שיוך מחדש", "Reassignment required"),
          ...(candidate ? { candidate: candidate.text } : {}) } } : {}),
      };
    })),
    canUndo: data.canUndo, canRedo: data.canRedo,
  };
}

/** Explicit, current-only export. Never overwrite a work file or follow a redirected work folder. */
export async function exportTags(root: string, state: VerifiedTags) {
  const file = "work/EditorLM-tags-" + randomUUID() + ".json";
  const { documents, passages } = visibleTags(state);
  const data = {
    format: "editorlm-tags", schemaVersion: 1, createdAt: new Date().toISOString(), revision: state.data.revision,
    offsetConvention: "UTF-16, leading BOM removed, line endings LF, end exclusive",
    tags: [...state.data.tags.values()],
    documents: [...documents.values()].map(d => ({ ...d, role: eligibility(d.path),
      ...(state.issues.has(d.id) ? { issue: state.issues.get(d.id)!.code } : {}) })),
    passages: [...passages.values()].map(p => {
      const current = state.active.get(p.id), file = documents.get(p.documentId)!.path;
      return { ...p, anchor: current ?? p.anchor, needsReview: !current, role: eligibility(file),
        ...(current?.kind === "text" && eligibility(file) === "source" ? { quote: current.text } : {}) };
    }),
  };
  const base = await fs.realpath(root);
  const work = path.join(base, "work");
  try { await fs.mkdir(work); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  const body = JSON.stringify(data, null, 2) + "\n";
  await state.files.validate();
  const folder = await fs.lstat(work);
  if (folder.isSymbolicLink() || !folder.isDirectory() || await fs.realpath(work) !== work) throw new TagError("outside_project");
  // work/ can itself have become another project, even with no tagged files in it.
  if (await new ProjectBoundary(base).excludes(file)) throw new TagError("outside_project");
  if (tagToken(root) !== state.data.token) throw new TagError("changed");
  const target = path.join(base, file);
  const handle = await fs.open(target, "wx", 0o600);
  try {
    await handle.writeFile(body, "utf8");
    await handle.sync();
  } catch (e) {
    await handle.close();
    await fs.unlink(target).catch(() => {});
    throw e;
  } finally { await handle.close(); }
  return file;
}
