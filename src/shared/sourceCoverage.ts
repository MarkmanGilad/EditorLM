/** Coverage evidence is published only by processing/review, never by readiness reads. */
export const coverageDomains: Record<string, string[]> = {
  text: ["text"], code: ["text"], "structured-text": ["text"], markdown: ["text", "linked-content"],
  csv: ["cells"], excel: ["cells", "objects", "presentation", "external-content", "structure"],
  html: ["text", "objects", "presentation", "external-content"], rtf: ["text", "objects", "presentation"],
  email: ["text", "attachments", "objects"],
  pdf: ["text", "appearance", "attachments"], image: ["appearance"],
  docx: ["text", "structure", "objects", "presentation"], pptx: ["text", "visuals"],
  notebook: ["text", "visuals"], media: ["speech"], opaque: ["structure", "content"],
};
export const coverageAdapter = (format: string) => `${format}:${format === "docx" ? 7 : format === "pdf" ? 5 : ["html", "rtf"].includes(format) ? 4 : format === "csv" ? 2 : 1}`;
export function coverageDomainComplete(domain: any, format: string): boolean {
  if (format === "pdf" && domain?.id === "pdf-inventory-incomplete") return false;
  return ["reviewed", "not_material"].includes(domain.status) || format === "pdf" && domain.id === "attachments"
    && domain.domain === "attachments" && domain.status === "pending" && domain.presence === "unknown"
    && domain.occurrenceCount === 0 && domain.completionRequired === false && ["catalog_scan_no_findings", "attachment_scan_limit_no_findings"].includes(domain.inventoryBasis);
}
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
  const required = ({ csv: 2, rtf: 4 } as Record<string, number>)[record.format];
  return required === undefined || record.lastProcessed?.processorVersion === required;
}
export function sourceCoverageComplete(record: Record<string, any>, source = ""): boolean {
  const p = record.lastProcessed, c = p?.coverage;
  if (record.format === "markdown") {
    const inventory = p?.markdownImageInventory;
    if (!inventory || inventory.version !== 1 || inventory.sourceSha256 !== record.sourceSha256 || !Array.isArray(inventory.domains)
      || inventory.domains.some((image: any) => !c?.domains?.some((d: any) => d.id === image.id && d.domain === "linked-content" && d.presence === "present"))) return false;
  }
  if (["markdown", "html", "rtf", "email"].includes(record.format) && c?.domains?.some((d: any) => (d.visualKind === "linked-image" || ["img", "image", "input"].includes(d.objectType))
    && ["reviewed", "not_material"].includes(d.status) && !p.derivatives?.some((e: any) => e.sourceSha256 === record.sourceSha256 && e.imageDomainIds?.includes(d.id)))) return false;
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
    && c.domains.every((d: any) => coverageDomainComplete(d, record.format));
}


/** Literal extraction and syntax inventory, never an attestation of agent review. */
export function directTextCoverage(format: string, sourceSha256: string, canonicalTextSha256: string | null,
  locationMapSha256: string | null, inventory?: { images: unknown[]; domains: unknown[]; otherEmbeddedContent: boolean }) {
  if (!["text", "code", "structured-text", "markdown"].includes(format) || format === "markdown" && !inventory) {
    throw new Error("Direct text coverage requires a supported format and its Markdown inventory.");
  }
  const linked = !!inventory && (inventory.images.length > 0 || inventory.otherEmbeddedContent);
  return {
    schemaVersion: 1, adapter: coverageAdapter(format), sourceSha256, canonicalTextSha256, locationMapSha256,
    scope: { kind: "whole", context: "Local literal extraction", description: "Complete literal text; code is not executed and external content is not fetched." },
    tool: { name: "EditorLM direct text extractor", version: "1" },
    domains: [{ id: "text", domain: "text", status: "reviewed", scanned: true, presence: "present", capabilities: ["detect", "extract"],
      basis: "Complete registered literal text extracted at the checked version.", note: "Literal extraction only; no agent verification or code execution." },
      ...(format === "markdown" ? [{ id: "linked-content", domain: "linked-content", status: linked ? "pending" : "reviewed", scanned: true,
        presence: linked ? "present" : "absent", capabilities: ["detect"], basis: "Markdown image and embedded HTML scan.",
        note: linked ? "Inspect embedded content with an available tool." : "No embedded image/object syntax found." }, ...inventory!.domains] : [])],
  };
}
