import { validPdfInventoryBinding } from "./pdfReview.js";
/** Shared schema for slide/cell text locations and deduplicated visual bytes. */
import { validXlsxExtractionMap } from "./xlsxInventory.js";
const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/svg+xml": "svg" };
const object = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;

export function validDocxMapping(m: unknown, item: Record<string, any>, sourceSha256: string): boolean {
  const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (object(m) && m.method === "embedded_image") {
    return m.status === "verified" && m.sourceSha256 === sourceSha256 && digest(sourceSha256)
      && m.elementId === item.elementId && m.contextSha256 === item.contextSha256 && digest(m.contextSha256)
      && digest(m.assetSha256) && m.assetId === `asset-${m.assetSha256}`
      && typeof m.assetPath === "string" && /^\.editorlm\/processed\/[^/]+\/images\/[a-f0-9]{64}\.(png|jpg)$/.test(m.assetPath)
      && !m.assetPath.includes("\\") && !m.assetPath.split("/").some((p: string) => p === "." || p === "..")
      && m.assetPath.split("/").at(-1)?.split(".")[0] === m.assetSha256
      && [m.basis, m.contextBasis].every(v => typeof v === "string" && v.trim().length > 0 && v.length <= 4000)
      && Object.keys(m).every(k => ["status", "method", "sourceSha256", "elementId", "contextSha256", "assetId", "assetSha256", "assetPath", "basis", "contextBasis"].includes(k));
  }
  if (!object(m) || m.status !== "verified" || m.method !== "agent_visual" || m.sourceSha256 !== sourceSha256
    || !digest(m.sourceSha256) || m.elementId !== item.elementId || m.contextSha256 !== item.contextSha256 || !digest(m.contextSha256)
    || !digest(m.derivativeId) || !digest(m.derivativeSha256) || !digest(m.manifestSha256)
    || !positive(m.pageStart) || !positive(m.pageEnd) || m.pageEnd < m.pageStart
    || typeof m.basis !== "string" || !m.basis.trim() || m.basis.length > 4000
    || typeof m.derivativePath !== "string" || !/^\.editorlm\/processed\/[^/]+\/review-derivative-[a-f0-9]{64}\.pdf$/.test(m.derivativePath)
    || m.derivativePath.includes("\\") || m.derivativePath.split("/").includes("..")
    || !m.derivativePath.endsWith(`/review-derivative-${m.derivativeId}.pdf`)
    || m.manifestPath !== m.derivativePath.slice(0, -4) + ".json") return false;
  if (m.crop !== undefined) {
    const c = m.crop;
    if (!object(c) || Object.keys(c).length !== 4 || m.pageStart !== m.pageEnd
      || !["left", "top", "right", "bottom"].every(k => typeof c[k] === "number" && Number.isFinite(c[k]) && c[k] >= 0 && c[k] <= 1)
      || c.left >= c.right || c.top >= c.bottom) return false;
  }
  return true;
}

/** Called only after validating the enclosing map and mapping. */
export function docxMappingEvidence(m: Record<string, any>): Array<[string, string]> {
  return m.method === "embedded_image" ? [[m.assetPath, m.assetSha256]]
    : [[m.derivativePath, m.derivativeSha256], [m.manifestPath, m.manifestSha256]];
}

/** Inventory validation is structural; it does not certify rendering or coverage. */
export function validDocxInventory(value: unknown, sourceSha256: string): boolean {
  const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  const text = (v: unknown) => typeof v === "string" && v.length > 0;
  if (!object(value) || value.inventoryVersion !== 5 || value.scanComplete !== true
    || !digest(sourceSha256) || value.sourceSha256 !== sourceSha256 || value.targetView !== "current-text-without-deletions"
    || !["parts", "paragraphs", "visuals", "gaps", "excluded", "alternateChoices"].every(k => Array.isArray(value[k]))) return false;
  const safePart = (p: unknown): p is string => typeof p === "string" && p.length > 0 && !p.includes("\\")
    && p.split("/").every(c => c.length > 0 && c !== "." && c !== "..");
  const dispositions = ["scanned_story_or_visual_labels", "visual_dependency", "excluded_from_selected_view", "package_relationship_metadata",
    "presentation_support_requires_review", "document_metadata_not_body_evidence", "media_without_selected_occurrence", "uninterpreted_part"];
  if (!Array.isArray(value.packageParts) || !value.packageParts.length || value.packageParts.length > 10000) return false;
  const packageParts = new Map<string, any>();
  let total = 0;
  for (const part of value.packageParts) {
    if (!object(part) || !safePart(part.sourcePart) || packageParts.has(part.sourcePart) || !digest(part.sha256)
      || !Number.isSafeInteger(part.sizeBytes) || part.sizeBytes < 0 || !dispositions.includes(part.status)) return false;
    total += part.sizeBytes; packageParts.set(part.sourcePart, part);
    if (part.status === "uninterpreted_part" && !value.gaps.some((g: any) => object(g) && g.sourcePart === part.sourcePart && g.reason === "uninterpreted_package_part")) return false;
  }
  if (total > 128 * 1024 * 1024 || packageParts.get("word/document.xml")?.status !== "scanned_story_or_visual_labels") return false;
  const ids = new Set<string>(), visualIds = new Set<string>();
  const location = (v: any) => object(v) && packageParts.has(v.sourcePart) && text(v.sourcePart) && !v.sourcePart.startsWith("/")
    && !v.sourcePart.includes("\\") && !v.sourcePart.split("/").includes("..")
    && text(v.structuralPath) && text(v.story) && text(v.sourceLocation)
    && text(v.elementId) && /^docx-[a-f0-9]{64}$/.test(v.elementId);
  const unique = (v: any) => { if (!location(v) || ids.has(v.elementId)) return false; ids.add(v.elementId); return true; };
  if (!Array.isArray(value.sections) || value.sections.length > 10000) return false;
  for (const [index, section] of value.sections.entries()) {
    if (!unique(section) || section.sourcePart !== "word/document.xml" || section.index !== index + 1
      || typeof section.differentFirstPage !== "boolean" || typeof section.evenAndOddHeaders !== "boolean"
      || section.mappingStatus !== "unresolved" || !Array.isArray(section.variants) || section.variants.length !== 6) return false;
    const slots = new Set<string>();
    for (const variant of section.variants) {
      if (!object(variant) || !["header", "footer"].includes(variant.kind) || !["default", "first", "even"].includes(variant.type)) return false;
      const slot = `${variant.kind}[${variant.type}]`;
      const eligible = variant.type === "default" || (variant.type === "first" ? section.differentFirstPage : section.evenAndOddHeaders);
      if (slots.has(slot) || variant.story !== `body/section[${index + 1}]/${slot}` || variant.eligible !== eligible
        || typeof variant.inherited !== "boolean" || variant.sourcePart === null && variant.inherited
        || !(variant.sourcePart === null || packageParts.has(variant.sourcePart))
        || !text(variant.displayCondition) || !text(variant.pageMapping)) return false;
      if (variant.sourcePart !== null && eligible && !value.parts.some((p: any) => object(p) && p.sourcePart === variant.sourcePart && p.story === variant.story)) return false;
      slots.add(slot);
    }
  }
  for (const visual of value.visuals) {
    if (!unique(visual) || !digest(visual.candidateSha256) || !Array.isArray(visual.images)
      || !Array.isArray(visual.labels) || !object(visual.dependencies) || !object(visual.dependencyTypes)
      || visual.mappingStatus !== "unresolved") return false;
    visualIds.add(visual.elementId);
    if (!Array.isArray(visual.metadata) || !Array.isArray(visual.geometry)) return false;
    for (const [part, sha] of Object.entries(visual.dependencies)) {
      if (sha !== "unresolved" && packageParts.get(part)?.sha256 !== sha) return false;
    }
    for (const image of visual.images) if (!object(image) || !digest(image.sha256) || packageParts.get(image.sourcePart)?.sha256 !== image.sha256) return false;
  }
  for (const paragraph of value.paragraphs) {
    if (!unique(paragraph) || typeof paragraph.text !== "string"
      || paragraph.visualParent !== null && !visualIds.has(paragraph.visualParent)) return false;
  }
  for (const visual of value.visuals) {
    if (visual.parentElementId !== null && !visualIds.has(visual.parentElementId)) return false;
    for (const label of visual.labels) if (!unique(label) || typeof label.text !== "string" || label.visualParent !== visual.elementId) return false;
  }
  return value.parts.every((p: any) => object(p) && packageParts.has(p.sourcePart) && text(p.story) && text(p.status))
    && value.gaps.every((g: any) => object(g) && text(g.reason));
}

export function validVisualMap(value: unknown): boolean {
  if (!object(value)) return false;
  if (value.format === 'excel' && value.schemaVersion === 7) return validXlsxExtractionMap(value, true);
  const docx = value.format === "docx" && value.schemaVersion === 6;
  if (docx ? !validDocxInventory(value.docxInventory, value.sourceSha256) : value.schemaVersion !== 5) return false;
  const kind = docx ? "docx-element" : value.format === "pptx" ? "slide" : value.format === "notebook" ? "cell" : undefined;
  if (!kind) return false;
  const count = docx ? 0 : value[kind === "slide" ? "slideCount" : "cellCount"];
  if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(value.entries) || !Array.isArray(value.visualAssets)) return false;
  const docxLocations = docx ? [...value.docxInventory.paragraphs, ...value.docxInventory.visuals,
    ...value.docxInventory.visuals.flatMap((v: any) => v.labels)] : [];
  const location = (item: unknown): item is Record<string, any> => object(item) && item.unitKind === kind && (docx
    ? docxLocations.some((v: any) => ["elementId", "sourceLocation", "sourcePart", "structuralPath", "story"].every(k => v[k] === item[k]))
    : (
    positive(item.unitIndex) && item.unitIndex <= count
    && typeof item.elementId === "string" && item.elementId.length > 0 && item.elementId.length <= 512
    && typeof item.sourceLocation === "string" && (item.sourceLocation === `${kind}[${item.unitIndex}]` || item.sourceLocation.startsWith(`${kind}[${item.unitIndex}]/`))
    && (item.outputIndex === undefined || positive(item.outputIndex))));
  const documentAlternative = (entry: any) => object(entry) && entry.kind === "alternative-result" && entry.sourceLocation === "document"
    && entry.unitKind === undefined && entry.unitIndex === undefined && object(entry.provenance);
  if (!value.entries.every((entry: any) => (location(entry) || documentAlternative(entry)) && positive(entry.parsedTextLineStart)
    && positive(entry.parsedTextLineEnd) && entry.parsedTextLineEnd >= entry.parsedTextLineStart)) return false;
  const ids = new Set<string>(), occurrences = new Set<string>();
  for (const asset of value.visualAssets) {
    if (!object(asset) || typeof asset.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(asset.sha256)
      || asset.id !== `asset-${asset.sha256}` || ids.has(asset.id)
      || !positive(asset.sizeBytes) || !Array.isArray(asset.occurrences) || !asset.occurrences.length) return false;
    if (asset.renderOnly === true) {
      if (asset.mimeType !== (kind === "slide" || docx ? "application/xml" : "application/json") || Object.hasOwn(asset, "path")) return false;
    } else if (!Object.hasOwn(extensions, asset.mimeType) || asset.path !== `images/${asset.sha256}.${extensions[asset.mimeType]}`) return false;
    ids.add(asset.id);
    for (const item of asset.occurrences) {
      if (!location(item) || occurrences.has(item.elementId)) return false;
      if (docx && !value.docxInventory.visuals.some((v: any) => v.elementId === item.elementId && v.candidateSha256 === item.contextSha256)) return false;
      if (docx && asset.renderOnly !== true && !value.docxInventory.visuals.some((v: any) =>
        v.elementId === item.elementId && v.imageOnly === true && v.images.length === 1 && v.images[0].sha256 === asset.sha256)) return false;
      if (docx && item.review !== undefined) {
        if (!object(item.review) || !["pending", "unresolved", "reviewed", "not_material"].includes(item.review.status)) return false;
        if (["reviewed", "not_material"].includes(item.review.status)
          ? !validDocxMapping(item.review.mapping, item, value.sourceSha256) : item.review.mapping !== undefined) return false;
        const mapping = item.review.mapping;
        if (mapping?.method === "embedded_image" && (asset.renderOnly === true || mapping.assetId !== asset.id
          || mapping.assetSha256 !== asset.sha256 || !mapping.assetPath.endsWith("/" + asset.path)
          || !value.docxInventory.visuals.some((v: any) => v.elementId === item.elementId && v.embeddedImageReviewEligible === true))) return false;
      }
      occurrences.add(item.elementId);
    }
  }
  return !docx || occurrences.size === value.docxInventory.visuals.length;
}

export const defaultNotebookOutputLimits = { max_output_lines: 2000, max_output_bytes: 256000, max_total_output_bytes: 2000000 };
const maximumNotebookOutputLimits = { max_output_lines: 1000000, max_output_bytes: 64000000, max_total_output_bytes: 128000000 };
export type NotebookOutputLimits = Partial<typeof defaultNotebookOutputLimits>;
export function notebookOutputLimits(value?: unknown): typeof defaultNotebookOutputLimits {
  if (value === undefined) return { ...defaultNotebookOutputLimits };
  if (!object(value) || Object.keys(value).some(k => !Object.hasOwn(defaultNotebookOutputLimits, k))) throw new Error("Invalid notebook_output_limits fields.");
  const limits = { ...defaultNotebookOutputLimits };
  for (const key of Object.keys(value) as Array<keyof typeof limits>) {
    if (!positive(value[key]) || value[key] > maximumNotebookOutputLimits[key]) throw new Error("Invalid notebook output limit.");
    limits[key] = value[key];
  }
  return limits;
}

export function visualCoverageComplete(record: Record<string, any>, source = ""): boolean {
  if (record.format === "pdf" && (!validPdfInventoryBinding(record) || record.lastProcessed?.visualCoverage?.inventoryScanComplete === false)) return false;
  if (!["pptx", "notebook", "docx"].includes(record.format) && record.format !== "pdf" && record.lastProcessed?.sourceContainer !== "xlsx" && !source.toLowerCase().endsWith('.xlsx')) return true;
  const p = record.lastProcessed, c = p?.visualCoverage;
  return Boolean(c && c.sourceSha256 === record.sourceSha256 && c.canonicalTextSha256 === p.canonicalTextSha256
    && c.locationMapSha256 === p.locationMapSha256 && /^[0-9a-f]{64}$/.test(c.locationMapSha256 ?? "")
    && Number.isSafeInteger(c.occurrenceCount) && c.occurrenceCount >= 0
    && c.resolvedCount === c.occurrenceCount && c.pendingCount === 0 && c.unresolvedCount === 0);
}
