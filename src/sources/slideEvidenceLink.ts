import { canonicalEvidenceSourcePath } from "../core/projectLayout.js";
import { splitDesktopEvidenceQuery } from "../integrations/pdfPageNavigation.js";
import { inspectCanonicalTextReadiness } from "./canonicalTextReadiness.js";
import { readSourceRegistry, safeProjectFile, type SourceRegistry } from "./sourceRegistry.js";

export interface SlideCitation {
  sourceId: string;
  versionId: string;
  canonicalRevision: number;
  slide: number;
  line: number;
}

/** A standalone link retains the source line even when delivery removes the
 * working document's source-ref comments. No path is embedded in the link. */
export function buildSlideLink(citation: SlideCitation, projectId?: string): string {
  const { sourceId, versionId, canonicalRevision, slide, line } = citation;
  const parameters = new URLSearchParams({ sourceId, versionId, canonicalRevision: String(canonicalRevision), slide: String(slide), line: String(line) });
  if (projectId !== undefined) {
    parameters.set("projectId", projectId);
    splitDesktopEvidenceQuery(parameters.toString(), parseSlideQuery);
  } else parseSlideQuery(parameters.toString());
  return (projectId ? "editorlm" : "vscode") + "://editorlm.editorlm/open-slide?" + parameters;
}

export function parseSlideQuery(query: string): SlideCitation {
  if (query.length > 4096) throw new Error("Invalid slide link.");
  decodeURIComponent(query);
  const params = new URLSearchParams(query);
  const keys = ["sourceId", "versionId", "canonicalRevision", "slide", "line"];
  if ([...params.keys()].length !== keys.length || keys.some(key => params.getAll(key).length !== 1)) {
    throw new Error("Missing, duplicate or unexpected slide link parameters.");
  }
  const sourceId = params.get("sourceId")!, versionId = params.get("versionId")!;
  if (!sourceId || sourceId.length > 128 || sourceId !== sourceId.trim() || /[\x00-\x1f\x7f]/.test(sourceId)
    || !/^v[1-9]\d*$/.test(versionId) || !Number.isSafeInteger(Number(versionId.slice(1)))) throw new Error("Invalid presentation identity or version.");
  function integer(key: string, allowZero = false) {
    const value = params.get(key)!;
    if (!((allowZero && value === "0") || /^[1-9]\d*$/.test(value)) || !Number.isSafeInteger(Number(value))) throw new Error("Invalid " + key + " in slide link.");
    return Number(value);
  }
  return { sourceId, versionId, canonicalRevision: integer("canonicalRevision", true), slide: integer("slide"), line: integer("line") };
}

export function parseSlideFragment(fragment: string) {
  const match = /^slide=([1-9]\d*)(?:[-–—]([1-9]\d*))?$/i.exec(fragment);
  const slide = Number(match?.[1]), end = Number(match?.[2] ?? slide);
  if (!Number.isSafeInteger(slide) || !Number.isSafeInteger(end) || end < slide) throw new Error("Invalid slide number or range.");
  return { slide, end };
}

/** Labels can qualify a target, but never choose it. Ignore unrelated numbers
 * (such as the "4.2" in a deck title) and unrecognised natural-language labels. */
export function slideLabelRange(label: string) {
  const plain = label.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069*_]/g, "");
  const match = /(?:^|[\s,(，:·–—-])(?:slides?|שקף|שקפים|שקופית|שקופיות)\s*[:#]?\s*(\d+)(?:\s*[-–—־]\s*(\d+))?\s*[.)\]]*$/i.exec(plain);
  return match ? parseSlideFragment("slide=" + match[1] + (match[2] ? "-" + match[2] : "")) : undefined;
}

export function registeredPresentation(registry: SourceRegistry, sourceId: string) {
  const entries = Object.entries(registry.sources).filter(([, record]) => record.sourceId === sourceId);
  if (entries.length !== 1) throw new Error("The cited presentation was deleted or has no unique registered identity.");
  const [source, record] = entries[0]!;
  if (Object.hasOwn(registry.unresolvedIdentities, source) || Object.values(registry.unresolvedIdentities).some(
    item => Array.isArray(item.candidateSourceIds) && item.candidateSourceIds.includes(sourceId))) throw new Error("Resolve the presentation identity before using this link.");
  if (record.format !== "pptx" || !/\.pptx$/i.test(source) || canonicalEvidenceSourcePath(source) !== source) throw new Error("The cited source is not a PowerPoint presentation.");
  return { source, record };
}

export interface SlideEntry { unitKind?: string; unitIndex?: number; parsedTextLineStart: number; parsedTextLineEnd: number }

export function slideAtLine(entries: SlideEntry[], slide: number, line: number): boolean {
  return entries.some(entry => entry.unitKind === "slide" && entry.unitIndex === slide
    && entry.parsedTextLineStart <= line && line <= entry.parsedTextLineEnd);
}

/** Recheck the source and extraction map hashes before opening the original. */
export async function resolveSlideLink(root: string, query: string, hebrew = false) {
  const citation = parseSlideQuery(query);
  const { source, record } = registeredPresentation(await readSourceRegistry(root), citation.sourceId);
  const { version, entries, slideCount } = await inspectCanonicalTextReadiness(root, source, record);
  if (version.versionId !== citation.versionId || version.canonicalRevision !== citation.canonicalRevision) throw new Error(hebrew
    ? "המצגת השתנתה. יש לבקש מהסוכן לעדכן את ההפניה." : "The cited presentation or its text changed. Refresh the citation.");
  if (slideCount && citation.slide > slideCount) throw new Error(hebrew
    ? "שקף " + citation.slide + " לא קיים. במצגת יש " + slideCount + " שקפים."
    : "No slide " + citation.slide + ". This presentation has " + slideCount + " slides.");
  if (!slideCount || !slideAtLine(entries, citation.slide, citation.line)) throw new Error(hebrew
    ? "השקף אינו תואם לשורת המקור. יש לבקש מהסוכן לבדוק את ההפניה." : "The cited slide does not match the current presentation and source line.");
  return { absolutePath: await safeProjectFile(root, source), slide: citation.slide };
}
