import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { currentSourceVersion, fileSha256, readSourceRegistry, safeProjectFile, RegistryError } from "./sourceRegistry.js";
import { validPageBounds } from "../shared/locationMap.js";
import { validateLinkedImageEvidence } from "./retainedVisualEvidence.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export async function getLinkedImageReview(root: string, source: string, filter: { itemType: string; status: string; view: string; cursor?: unknown; limit: number }) {
  const record = (await readSourceRegistry(root)).sources[source];
  if (!record || !["markdown", "html", "rtf", "email"].includes(record.format)) throw new RegistryError("Register this Markdown, HTML, RTF or EML source first.");
  const version = await currentSourceVersion(root, source, record), p = record.lastProcessed;
  if (version.sourceSha256 !== record.sourceSha256 || version.canonicalTextSha256 !== p?.canonicalTextSha256) throw new RegistryError("Source changed; refresh processing before reviewing images.");
  let detected: any[];
  if (record.format === "markdown") {
    const inventory = p.markdownImageInventory;
    if (inventory?.version !== 1 || inventory.sourceSha256 !== version.sourceSha256 || !Array.isArray(inventory.domains)) throw new RegistryError("Process this Markdown source with the current image inventory before review.");
    detected = inventory.domains;
  } else if (record.format === "email") {
    if (!p.locationMapPath) throw new RegistryError("Extract the email before reviewing images.");
    const file = await safeProjectFile(root, p.locationMapPath);
    if (await fileSha256(file) !== p.locationMapSha256) throw new RegistryError("Email map changed. Re-extract before review.");
    const map = JSON.parse(await fs.readFile(file, "utf8"));
    if (!validPageBounds(map) || map.sourcePath !== source || map.sourceSha256 !== version.sourceSha256
      || map.canonicalTextSha256 !== version.canonicalTextSha256 || map.emailInventory?.version !== 1 || !Array.isArray(map.emailInventory.images))
      throw new RegistryError("Current email image inventory is unavailable.");
    detected = map.emailInventory.images;
  } else if (record.format === "rtf") {
    if (!p.locationMapPath || p.processorVersion !== 4) throw new RegistryError("Extract this RTF source with the current image inventory before review.");
    const file = await safeProjectFile(root, p.locationMapPath);
    if (await fileSha256(file) !== p.locationMapSha256) throw new RegistryError("RTF location map changed; re-extract before review.");
    const map = JSON.parse(await fs.readFile(file, "utf8"));
    if (!validPageBounds(map) || map.sourcePath !== source || map.sourceSha256 !== version.sourceSha256
      || map.canonicalTextSha256 !== version.canonicalTextSha256 || map.rtfInventory?.version !== 4 || !Array.isArray(map.rtfInventory.images)) throw new RegistryError("Current RTF image inventory is unavailable.");
    detected = map.rtfInventory.images;
  } else {
    if (!p.locationMapPath) throw new RegistryError("Extract this HTML source before reviewing its images.");
    const file = await safeProjectFile(root, p.locationMapPath);
    if (await fileSha256(file) !== p.locationMapSha256) throw new RegistryError("HTML location map changed; re-extract before review.");
    const map = JSON.parse(await fs.readFile(file, "utf8"));
    if (!validPageBounds(map) || map.sourcePath !== source || map.sourceSha256 !== version.sourceSha256 || map.canonicalTextSha256 !== version.canonicalTextSha256
      || map.htmlInventory?.version !== 4 || map.htmlInventory.scanComplete !== true) throw new RegistryError("Current HTML image inventory is unavailable.");
    const resources = map.htmlInventory.summaries?.["external-content"]?.items ?? [];
    detected = map.htmlInventory.objects.filter((item: any) => ["img", "image", "input"].includes(item.objectType)).map((item: any) => ({ ...item,
      references: resources.filter((ref: any) => item.dependencyIds?.includes(ref.id)).map((ref: any) => ({ value: ref.resource ?? ref.value,
        sha256: ref.resourceSha256 ?? ref.sha256, truncated: ref.valueLength > (ref.resource ?? ref.value).length })) }));
  }
  const all = await Promise.all(detected.map(async item => {
    const decision = p.coverage?.sourceSha256 === version.sourceSha256 ? p.coverage.domains?.find((d: any) => d.id === item.id) : undefined;
    let status = decision?.status ?? item.status ?? "pending", evidenceUnavailable = false;
    if (["reviewed", "not_material"].includes(status)) {
      try { await validateLinkedImageEvidence(root, record, item.id); }
      catch { status = "unresolved"; evidenceUnavailable = true; }
    }
    return { ...item, itemType: "visual", elementId: item.id, itemId: item.id, domainId: item.id, completionRequired: true,
      status, ...(evidenceUnavailable ? { evidenceUnavailable, note: "Stored image-review evidence is missing or changed; restore it before claiming verification. Existing canonical text remains available." } : {}), ...(decision?.basis ? { basis: decision.basis } : {}),
      reviewMethod: "source_coverage", nextAction: "Inspect the original image at this occurrence; publish its located result with editorlm_submit_source_coverage, preserving all other coverage domains. Missing or inaccessible images stay unresolved. Resource references are not download authorization." };
  }));
  const selected = filter.itemType === "page" ? [] : all.filter(item => filter.view === "history"
    ? ["reviewed", "not_material"].includes(item.status) : !["reviewed", "not_material"].includes(item.status) && (filter.status === "all" || item.status === filter.status));
  const revision = hash(JSON.stringify([version, p.locationMapSha256 ?? null, all, filter.itemType, filter.status, filter.view]));
  let offset = 0;
  if (filter.cursor !== undefined) {
    if (typeof filter.cursor !== "string" || !/^[a-f0-9]{64}:\d{1,10}$/.test(filter.cursor)) throw new RegistryError("Invalid image review cursor.");
    const [binding, index] = filter.cursor.split(":");
    if (binding !== revision) throw new RegistryError("Image review queue changed; restart without a cursor.");
    offset = Number(index); if (offset > selected.length) throw new RegistryError("Image review cursor is outside its bounds.");
  }
  const items: any[] = []; let bytes = 0;
  for (const item of selected.slice(offset, offset + filter.limit)) {
    const length = Buffer.byteLength(JSON.stringify(item)); if (items.length && bytes + length > 250000) break;
    items.push(item); bytes += length;
  }
  const next = offset + items.length;
  return { source, version, locationMapSha256: p.locationMapSha256 ?? null, itemType: filter.itemType, status: filter.status,
    view: filter.view, items, nextCursor: next < selected.length ? `${revision}:${next}` : null };
}
