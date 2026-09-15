/** Shared schema for slide/cell text locations and deduplicated visual bytes. */
const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/svg+xml": "svg" };
const object = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;

export function validVisualMap(value: unknown): boolean {
  if (!object(value) || value.schemaVersion !== 5) return false;
  const kind = value.format === "pptx" ? "slide" : value.format === "notebook" ? "cell" : undefined;
  if (!kind) return false;
  const count = value[kind === "slide" ? "slideCount" : "cellCount"];
  if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(value.entries) || !Array.isArray(value.visualAssets)) return false;
  const location = (item: unknown): item is Record<string, any> => object(item) && item.unitKind === kind
    && positive(item.unitIndex) && item.unitIndex <= count
    && typeof item.elementId === "string" && item.elementId.length > 0 && item.elementId.length <= 512
    && typeof item.sourceLocation === "string" && (item.sourceLocation === `${kind}[${item.unitIndex}]` || item.sourceLocation.startsWith(`${kind}[${item.unitIndex}]/`))
    && (item.outputIndex === undefined || positive(item.outputIndex));
  if (!value.entries.every((entry: unknown) => location(entry) && positive(entry.parsedTextLineStart)
    && positive(entry.parsedTextLineEnd) && entry.parsedTextLineEnd >= entry.parsedTextLineStart)) return false;
  const ids = new Set<string>(), occurrences = new Set<string>();
  for (const asset of value.visualAssets) {
    if (!object(asset) || typeof asset.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(asset.sha256)
      || asset.id !== `asset-${asset.sha256}` || ids.has(asset.id)
      || !positive(asset.sizeBytes) || !Array.isArray(asset.occurrences) || !asset.occurrences.length) return false;
    if (asset.renderOnly === true) {
      if (asset.mimeType !== (kind === "slide" ? "application/xml" : "application/json") || Object.hasOwn(asset, "path")) return false;
    } else if (!Object.hasOwn(extensions, asset.mimeType) || asset.path !== `images/${asset.sha256}.${extensions[asset.mimeType]}`) return false;
    ids.add(asset.id);
    for (const item of asset.occurrences) {
      if (!location(item) || occurrences.has(item.elementId)) return false;
      occurrences.add(item.elementId);
    }
  }
  return true;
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

export function visualCoverageComplete(record: Record<string, any>): boolean {
  if (record.format !== "pptx" && record.format !== "notebook") return true;
  const p = record.lastProcessed, c = p?.visualCoverage;
  return Boolean(c && c.sourceSha256 === record.sourceSha256 && c.canonicalTextSha256 === p.canonicalTextSha256
    && c.locationMapSha256 === p.locationMapSha256 && /^[0-9a-f]{64}$/.test(c.locationMapSha256 ?? "")
    && Number.isSafeInteger(c.occurrenceCount) && c.occurrenceCount >= 0
    && c.resolvedCount === c.occurrenceCount && c.pendingCount === 0 && c.unresolvedCount === 0);
}
