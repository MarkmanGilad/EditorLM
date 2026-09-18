/** Coverage evidence is published only by processing/review, never by readiness reads. */
export const coverageDomains: Record<string, string[]> = {
  text: ["text"], code: ["text"], "structured-text": ["text"], markdown: ["text", "linked-content"],
  csv: ["cells"], excel: ["cells", "objects", "presentation", "external-content", "structure"],
  html: ["text", "objects", "presentation", "external-content"], rtf: ["text", "objects", "presentation"],
  pdf: ["text", "appearance", "attachments"], image: ["appearance"],
  docx: ["text", "structure", "objects", "presentation"], pptx: ["text", "visuals"],
  notebook: ["text", "visuals"], opaque: ["structure", "content"],
};
export const coverageAdapter = (format: string) => `${format}:${format === "docx" ? 7 : format === "html" ? 4 : ["rtf", "pdf"].includes(format) ? 3 : format === "csv" ? 2 : 1}`;
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const nonempty = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v.length <= 4000;
export function validCoverage(c: any, format: string): boolean {
  if (!c || c.invalidated === true || c.schemaVersion !== 1 || c.adapter !== coverageAdapter(format) || !digest(c.sourceSha256)
    || !(c.canonicalTextSha256 === null || digest(c.canonicalTextSha256)) || !(c.locationMapSha256 === null || digest(c.locationMapSha256))
    || !c.scope || !["whole", "partial"].includes(c.scope.kind) || !nonempty(c.scope.context)
    || !nonempty(c.scope.description) || !nonempty(c.tool?.name) || !nonempty(c.tool?.version)
    || !Array.isArray(c.domains) || !c.domains.length || c.domains.length > 1000) return false;
  const ids = new Set<string>();
  for (const d of c.domains) {
    if (!d || !nonempty(d.id) || ids.has(d.id) || !nonempty(d.domain) || !nonempty(d.note)
      || !["reviewed", "not_material", "pending", "unresolved"].includes(d.status)
      || !["present", "absent", "unknown"].includes(d.presence)
      || typeof d.scanned !== "boolean" || !Array.isArray(d.capabilities)
      || d.capabilities.some((x: any) => !["detect", "extract", "render", "verify"].includes(x))
      || (d.status === "reviewed" || d.status === "not_material") && (!d.scanned || d.presence === "unknown" || !nonempty(d.basis))
      || d.presence === "absent" && !d.scanned) return false;
    ids.add(d.id);
  }
  return (coverageDomains[format] ?? coverageDomains.opaque!).every(domain => c.domains.some((d: any) => d.domain === domain));
}
export function currentXlsxInventoryBinding(record: Record<string, any>, source = ""): boolean {
  const p = record.lastProcessed;
  if (!source.toLowerCase().endsWith('.xlsx') && p?.sourceContainer !== 'xlsx') return true;
  const binding = p?.xlsxInventoryBinding;
  return Boolean(record.format === 'excel' && p?.sourceContainer === 'xlsx' && p.processorVersion === 2
    && binding?.version === 1 && binding.sourceSha256 === record.sourceSha256
    && binding.canonicalTextSha256 === p.canonicalTextSha256 && digest(binding.locationMapSha256)
    && binding.locationMapSha256 === p.locationMapSha256);
}
export function currentExtractionVersion(record: Record<string, any>): boolean {
  const required = ({ csv: 2, rtf: 3 } as Record<string, number>)[record.format];
  return required === undefined || record.lastProcessed?.processorVersion === required;
}
export function sourceCoverageComplete(record: Record<string, any>, source = ""): boolean {
  const p = record.lastProcessed, c = p?.coverage;
  if (!currentExtractionVersion(record) || !currentXlsxInventoryBinding(record, source)) return false;
  if (record.format === "docx") {
    const binding = p?.docxInventoryBinding;
    if (!binding || binding.version !== 5 || binding.sourceSha256 !== record.sourceSha256
      || binding.canonicalTextSha256 !== p.canonicalTextSha256 || !digest(binding.locationMapSha256)
      || binding.locationMapSha256 !== p.locationMapSha256) return false;
  }
  return validCoverage(c, record.format) && digest(c.canonicalTextSha256) && c.sourceSha256 === record.sourceSha256
    && c.sourceSha256 === p.sourceSha256 && c.canonicalTextSha256 === p.canonicalTextSha256
    && c.locationMapSha256 === (p.locationMapSha256 ?? null) && c.scope.kind === "whole"
    && c.domains.every((d: any) => d.status === "reviewed" || d.status === "not_material");
}
