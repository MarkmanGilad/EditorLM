import { createHash } from "node:crypto";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const object = (value: any): value is Record<string, any> => Boolean(value && typeof value === "object" && !Array.isArray(value));

/** Physical identity is verified independently of any claimed visual decision. */
export function validPdfPageInventory(value: any, sourceSha256: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !object(value) || value.inventoryVersion !== 1
    || value.sourceSha256 !== sourceSha256 || value.scanComplete !== true
    || !Number.isSafeInteger(value.pageCount) || value.pageCount < 1 || value.pageCount > 10000
    || !Array.isArray(value.pages) || value.pages.length !== value.pageCount
    || !Array.isArray(value.images) || !Array.isArray(value.gaps)) return false;
  return value.pages.every((page: any, index: number) => {
    const location = `page[${index + 1}]`;
    return object(page) && page.pageNumber === index + 1 && page.sourceLocation === location
      && page.elementId === `pdf-page-${hash(`${sourceSha256}:${location}`)}`
      && page.reviewScope === "whole_physical_page" && page.componentCoverage === "unknown"
      && page.appearanceStatus === "pending"
      && [page.mediaBox, page.cropBox].every(box => Array.isArray(box) && box.length === 4
        && box.every(n => typeof n === "number" && Number.isFinite(n)) && box[0] < box[2] && box[1] < box[3])
      && Number.isSafeInteger(page.rotation) && page.rotation % 90 === 0;
  });
}

export type PdfAppearanceDecision = {
  sourceSha256: string;
  elementId: string;
  pageNumber: number;
  status: "reviewed" | "not_material" | "unresolved";
  note: string;
  basis?: string;
  reviewScope?: "whole_physical_page";
  text?: string;
  textOrigin?: "visual_description" | "visual_transcription";
};

export function validPdfAppearanceDecision(value: any, page: any, sourceSha256: string): value is PdfAppearanceDecision {
  const text = (v: any, max: number) => typeof v === "string" && !!v.trim() && v.length <= max;
  if (!object(value) || Object.keys(value).some(k => !["sourceSha256", "elementId", "pageNumber", "status", "note", "basis", "reviewScope", "text", "textOrigin"].includes(k))
    || value.sourceSha256 !== sourceSha256 || value.elementId !== page.elementId || value.pageNumber !== page.pageNumber
    || !["reviewed", "not_material", "unresolved"].includes(value.status) || !text(value.note, 4000)) return false;
  if (value.status === "unresolved") return value.basis === undefined && value.reviewScope === undefined && value.text === undefined && value.textOrigin === undefined;
  if (!text(value.basis, 4000) || value.reviewScope !== "whole_physical_page") return false;
  return value.status === "not_material" ? value.text === undefined && value.textOrigin === undefined
    : text(value.text, 16000) && ["visual_description", "visual_transcription"].includes(value.textOrigin);
}

/** One physical row, with independent transcription and appearance obligations.
 * OCR confirmation never supplies an appearance decision. This projection is
 * read-only: pending/unresolved/history are derived, never persisted by a read.
 */
export function projectPdfReview(inventory: any, canonicalPages: ReadonlySet<number>, appearance: Partial<Record<string, PdfAppearanceDecision>>,
  ocr?: { sourceSha256: string; pages: Array<{ page: number; mode: string }>; queued: ReadonlySet<string>; corrections: ReadonlyMap<string, any> }) {
  const fail = (): never => { throw new Error("Invalid PDF review identity or state."); };
  if (!validPdfPageInventory(inventory, inventory?.sourceSha256)) fail();
  if ([...canonicalPages].some(page => !Number.isSafeInteger(page) || page < 1 || page > inventory.pageCount)) fail();
  const ids = new Set<string>(inventory.pages.map((p: any) => p.elementId));
  if (!object(appearance) || Object.keys(appearance).some(id => !ids.has(id))) fail();
  const modes = new Map<number, string>();
  if (ocr) {
    if (ocr.sourceSha256 !== inventory.sourceSha256 || ocr.pages.length !== inventory.pageCount) fail();
    for (const page of ocr.pages) {
      if (!Number.isSafeInteger(page.page) || page.page < 1 || page.page > inventory.pageCount
        || modes.has(page.page) || !["selectable", "ocr", "agent-vision"].includes(page.mode)) fail();
      modes.set(page.page, page.mode);
    }
    for (const id of new Set([...ocr.queued, ...ocr.corrections.keys()])) {
      const match = /^page-(\d{4,5})$/.exec(id);
      const page = match ? Number(match[1]) : 0;
      if (!modes.has(page) || id !== `page-${String(page).padStart(4, "0")}` || ocr.queued.has(id) && modes.get(page) === "selectable") fail();
    }
  }
  return (inventory.pages as Array<{ pageNumber: number; sourceLocation: string; elementId: string }>).map(page => {
    const itemId = `page-${String(page.pageNumber).padStart(4, "0")}`;
    const mode = modes.get(page.pageNumber), correction = ocr?.corrections.get(itemId);
    let transcription = canonicalPages.has(page.pageNumber) ? "published" : "requires_processing";
    if (correction) {
      if (!["confirmed", "corrected", "unresolved"].includes(correction.status)) fail();
      if (correction.status === "corrected" && (typeof correction.reviewedText !== "string" || !correction.reviewedText.trim())) fail();
      if (correction.status === "unresolved" && (typeof correction.note !== "string" || !correction.note.trim())) fail();
      transcription = correction.status === "unresolved" ? "unresolved"
        : correction.status === "confirmed" && mode !== "ocr" ? "pending" : "reviewed";
    } else if (ocr?.queued.has(itemId)) transcription = "pending";
    else if (mode && mode !== "selectable") fail(); // no OCR page may disappear from its review queue
    const decision = appearance[page.elementId];
    if (decision && !validPdfAppearanceDecision(decision, page, inventory.sourceSha256)) fail();
    const visual = decision?.status ?? "pending";
    const statuses = [transcription, visual];
    const status = statuses.some(s => s === "pending" || s === "requires_processing") ? "pending"
      : statuses.includes("unresolved") ? "unresolved" : "resolved";
    return { itemId, page: page.pageNumber, sourceLocation: page.sourceLocation, elementId: page.elementId,
      sourceSha256: inventory.sourceSha256, ...(mode ? { mode } : {}), status,
      ...((transcription === "unresolved" || visual === "unresolved") ? {
        note: [transcription === "unresolved" ? correction?.note : undefined, visual === "unresolved" ? decision?.note : undefined].filter(Boolean).join("; "),
        hasReviewedText: Boolean(correction?.reviewedText?.trim() || decision?.text?.trim()),
      } : {}),
      transcription: { status: transcription }, appearance: { status: visual, ...(decision ? { decision } : {}) } };
  });
}
