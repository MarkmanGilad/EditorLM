import { inspectCanonicalTextReadiness } from "./canonicalTextReadiness.js";
import { assertCanonicalWriterAvailable } from "./sourceRegistry.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { docxMappingEvidence, validVisualMap } from "../shared/visualSourceContract.js";
import { createWriterEnvironmentValidator, writerEnvironmentPlatformIssue } from "../shared/writerEnvironment.js";
import { validateRetainedVisualEvidence } from "./retainedVisualEvidence.js";
import { samePublicationVersion, currentSourceVersion, fileSha256, readSourceRegistry, RegistryError, safeProjectFile, saveSourceRegistry, withRegistryLock } from "./sourceRegistry.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const reject = (message: string): never => { throw new RegistryError(message); };
const statuses = ["pending", "reviewed", "not_material", "unresolved"];

async function prepareVisualMapping(root: string, mapping: any, sourceSha256: string, occurrence: any, directory: string, asset: any, visual: any, environmentCurrent: (state: any) => Promise<boolean>) {
  const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (mapping?.kind === "embedded_image") {
    if (Array.isArray(mapping) || Object.keys(mapping).some(k => !["kind", "asset_id", "asset_sha256", "basis", "context_basis"].includes(k))
      || mapping.asset_id !== asset.id || mapping.asset_sha256 !== asset.sha256 || asset.renderOnly === true
      || visual?.embeddedImageReviewEligible !== true
      || ![mapping.basis, mapping.context_basis].every(v => typeof v === "string" && v.trim() && v.length <= 4000)) {
      reject(`Direct ${occurrence.unitKind === 'xlsx-element' ? 'XLSX' : 'DOCX'} image review requires an eligible untransformed image, its exact asset identity and an explicit occurrence/context basis; otherwise retain unresolved or use a supported derivative.`);
    }
    const assetPath = path.relative(root, path.join(directory, asset.path)).split(path.sep).join("/");
    if (await fileSha256(await safeProjectFile(root, assetPath)) !== asset.sha256) reject("Embedded image changed before review.");
    return { files: [] as Array<[string, string, string]>, review: {
      status: "verified", method: "embedded_image", sourceSha256, elementId: occurrence.elementId,
      contextSha256: occurrence.contextSha256, assetId: asset.id, assetSha256: asset.sha256, assetPath,
      basis: mapping.basis, contextBasis: mapping.context_basis,
    } };
  }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)
    || Object.keys(mapping).some(k => !["derivative_path", "derivative_id", "derivative_sha256", "page_start", "page_end", "basis", "crop"].includes(k))
    || !digest(mapping.derivative_id) || !digest(mapping.derivative_sha256)
    || typeof mapping.derivative_path !== "string" || !/^\.editorlm\/tmp\/render\/[a-f0-9]{12}\/[a-f0-9]{64}\/document\.pdf$/.test(mapping.derivative_path)
    || !Number.isSafeInteger(mapping.page_start) || mapping.page_start < 1
    || !Number.isSafeInteger(mapping.page_end) || mapping.page_end < mapping.page_start
    || typeof mapping.basis !== "string" || !mapping.basis.trim() || mapping.basis.length > 4000) reject("DOCX visual completion requires verified derivative mapping with bounded pages and a visual identification basis.");
  if (mapping.crop !== undefined) {
    const c = mapping.crop;
    if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== 4
      || !["left", "top", "right", "bottom"].every(k => typeof c[k] === "number" && Number.isFinite(c[k]) && c[k] >= 0 && c[k] <= 1)
      || c.left >= c.right || c.top >= c.bottom || mapping.page_start !== mapping.page_end) reject("A DOCX crop requires one derivative page and a positive normalized rectangle.");
  }
  const pdf = await safeProjectFile(root, mapping.derivative_path);
  const manifest = await safeProjectFile(root, path.posix.join(path.posix.dirname(mapping.derivative_path), "office.json"));
  const manifestBytes = await fs.readFile(manifest), state = JSON.parse(manifestBytes.toString("utf8"));
  const manifestSha = createHash("sha256").update(manifestBytes).digest("hex");
  if (state.identity?.kind !== (occurrence.unitKind === 'xlsx-element' ? 'calc-pdf' : 'writer-pdf') || state.identity?.sourceSha256 !== sourceSha256
    || state.sourceSha256 !== sourceSha256 || state.derivativeId !== mapping.derivative_id || state.pdfSha256 !== mapping.derivative_sha256
    || !Array.isArray(state.pages) || !state.pages.length || mapping.page_end > state.pages.length
    || !state.pages.every((p: any, i: number) => p.page === i + 1)) reject("DOCX derivative identity or page range does not match this source.");
  if (!await environmentCurrent(state)) reject(writerEnvironmentPlatformIssue()?.message ?? "Writer environment changed or could not be verified; inspect a fresh derivative before submitting this mapping.");
  const stat = await fs.stat(pdf);
  if (!stat.isFile() || stat.size > 128000000 || await fileSha256(pdf) !== mapping.derivative_sha256) reject("DOCX derivative changed before review.");
  const target = path.join(directory, `review-derivative-${mapping.derivative_id}.pdf`);
  const targetManifest = path.join(directory, `review-derivative-${mapping.derivative_id}.json`);
  const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
  return { files: [[pdf, target, mapping.derivative_sha256], [manifest, targetManifest, manifestSha]] as Array<[string, string, string]>,
    review: { status: "verified", method: "agent_visual", sourceSha256, elementId: occurrence.elementId,
      contextSha256: occurrence.contextSha256, derivativeId: mapping.derivative_id, derivativeSha256: mapping.derivative_sha256,
      derivativePath: relative(target), manifestPath: relative(targetManifest), manifestSha256: manifestSha,
      pageStart: mapping.page_start, pageEnd: mapping.page_end, basis: mapping.basis,
      ...(mapping.crop ? { crop: mapping.crop } : {}) } };
}

async function load(root: string, source: string) {
  if (canonicalEvidenceSourcePath(source, await readProjectLayoutVersion(root)) !== source) reject("Use an exact registered evidence source path.");
  const registry = await readSourceRegistry(root), record = registry.sources[source], p = record?.lastProcessed;
  if (!record || (!["pptx", "notebook", "docx"].includes(record.format) && p?.sourceContainer !== 'xlsx') || !p?.locationMapPath?.startsWith(".editorlm/processed/")) reject("Extract the source with visual locations first.");
  const version = await currentSourceVersion(root, source, record);
  if (version.sourceSha256 !== record.sourceSha256 || p.sourceSha256 !== version.sourceSha256 || p.canonicalTextSha256 !== version.canonicalTextSha256) reject("Source or canonical text changed; re-extract before visual review.");
  const mapPath = await safeProjectFile(root, p.locationMapPath);
  if (await fileSha256(mapPath) !== p.locationMapSha256) reject("Visual locations changed; re-extract this source.");
  const map = JSON.parse(await fs.readFile(mapPath, "utf8"));
  if (!validVisualMap(map) || map.sourcePath !== source || map.format !== record.format || map.sourceSha256 !== version.sourceSha256 || map.canonicalTextSha256 !== version.canonicalTextSha256) reject("Invalid or stale visual locations.");
  const items = map.visualAssets.flatMap((asset: any) => asset.occurrences.map((item: any) => ({ asset, item })));
  for (const entry of items) {
    const { item } = entry;
    if (!statuses.includes(item.review?.status ?? "pending")) reject("Invalid visual review state.");
    if ((record.format === "docx" || p.sourceContainer === "xlsx") && ["reviewed", "not_material"].includes(item.review?.status)) {
      const m = item.review.mapping;
      try { await validateRetainedVisualEvidence(root, m, item, version.sourceSha256); }
      catch { (entry as any).evidenceUnavailable = true; }
    }
  }
  return { registry, record, p, version, mapPath, map, items };
}

const effectiveStatus = (entry: { item: any; evidenceUnavailable?: boolean }) => entry.evidenceUnavailable ? "unresolved" : entry.item.review?.status ?? "pending";

function counts(items: Array<{ item: any; evidenceUnavailable?: boolean }>, recorded = false) {
  const result = { occurrenceCount: items.length, resolvedCount: 0, pendingCount: 0, unresolvedCount: 0 };
  for (const entry of items) {
    const status = recorded ? entry.item.review?.status ?? "pending" : effectiveStatus(entry);
    if (status === "reviewed" || status === "not_material") result.resolvedCount++;
    else if (status === "unresolved") result.unresolvedCount++;
    else result.pendingCount++;
  }
  return result;
}

export async function getVisualReview(root: string, source: string, cursor?: unknown, limit: unknown = 20, filter?: { status: "pending" | "unresolved" | "all"; view: "work" | "history" }) {
  if (!Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 50) reject("Visual queue limit must be 1-50.");
  const state = await load(root, source);
  const selected = filter ? state.items.filter((entry: any) => {
    const status = effectiveStatus(entry);
    return filter.view === "history" ? status === "reviewed" || status === "not_material"
      : filter.status === "all" ? status === "pending" || status === "unresolved" : status === filter.status;
  }) : state.items;
  // Environment changes can alter the read-only projection without changing the map file.
  // Bind pagination to that projection so a cursor cannot silently skip newly pending items.
  const projection = state.items.map((entry: any) => [entry.item.elementId, effectiveStatus(entry)]);
  const cursorVersion = hash(JSON.stringify([state.p.locationMapSha256, filter ?? null, projection]));
  const previous = new Map<string, any>();
  const prior = state.map.priorVisualMap;
  if (prior && typeof prior.path === "string" && path.posix.dirname(prior.path) === path.posix.dirname(state.p.locationMapPath)) {
    try {
      const file = await safeProjectFile(root, prior.path);
      if (await fileSha256(file) === prior.sha256) {
        const map = JSON.parse(await fs.readFile(file, "utf8"));
        if (validVisualMap(map) && map.sourcePath === source && map.sourceSha256 === state.version.sourceSha256) {
          for (const asset of map.visualAssets) for (const item of asset.occurrences) {
            if (item.review) previous.set(`${asset.id}:${item.elementId}`, { item, canonicalTextSha256: map.canonicalTextSha256 });
          }
        }
      }
    } catch { /* Historical readings are optional; never substitute them for current coverage. */ }
  }
  let offset = 0;
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || !/^[a-f0-9]{64}:\d{1,10}$/.test(cursor)) reject("Invalid visual queue cursor.");
    const parts = (cursor as string).split(":");
    if (parts[0] !== cursorVersion) reject("Visual queue changed; restart without a cursor.");
    offset = Number(parts[1]);
  }
  if (offset > selected.length) reject("Visual queue cursor is outside its bounds.");
  const items = [];
  let bytes = 0;
  for (const entry of selected.slice(offset, offset + Number(limit))) {
    const { asset, item } = entry;
    const old = previous.get(`${asset.id}:${item.elementId}`);
    const reusable = old && old.item.contextSha256 === item.contextSha256 && old.item.sourceLocation === item.sourceLocation;
    const row = { assetId: asset.id, mimeType: asset.mimeType, assetSha256: asset.sha256, ...item, status: effectiveStatus(entry),
      ...((entry as any).evidenceUnavailable ? { evidenceUnavailable: true, verification: "evidence_unavailable",
        note: "This occurrence's retained evidence is missing or changed. Its recorded reading remains available without a current verification claim.",
        review: { ...item.review, recordedStatus: item.review.status, status: "unresolved",
          mapping: { ...item.review.mapping, status: "evidence_unavailable" } } } : {}),
      ...(state.p.sourceContainer === 'xlsx' ? { visualKind: state.map.xlsxInventory.visuals.find((v: any) => v.elementId === item.elementId)?.kind,
        embeddedImageReviewEligible: asset.renderOnly !== true && state.map.xlsxInventory.visuals.some((v: any) => v.elementId === item.elementId && v.embeddedImageReviewEligible === true),
        anchorBasis: 'Original worksheet anchor; not a verified full object extent or printed page.' } : {}),
      ...(state.record.format === "docx" ? { embeddedImageReviewEligible: asset.renderOnly !== true
        && state.map.docxInventory.visuals.some((v: any) => v.elementId === item.elementId && v.embeddedImageReviewEligible === true) } : {}),
      ...(reusable && !item.review ? { previousReview: { ...old.item.review, canonicalTextSha256: old.canonicalTextSha256, requiresContextCheck: true } } : {}) };
    const size = Buffer.byteLength(JSON.stringify(row));
    if (items.length && bytes + size > 250000) break;
    items.push(row); bytes += size;
  }
  const next = offset + items.length;
  return { source, version: state.version, locationMapSha256: state.p.locationMapSha256, ...counts(state.items), items,
    nextCursor: next < selected.length ? `${cursorVersion}:${next}` : null };
}

export async function submitVisualReview(root: string, source: string, request: Record<string, unknown>) {
  const fields = ["element_id", "status", "note", "reviewed_text", "text_origin", "mapping"];
  const batch = request.items !== undefined;
  const allowed = ["version", "location_map_sha256", ...(batch ? ["items"] : fields)];
  if (Object.keys(request).some(key => !allowed.includes(key))) reject("Invalid visual review fields.");
  const items = (batch ? request.items : [Object.fromEntries(fields.filter(k => request[k] !== undefined).map(k => [k, request[k]]))]) as any[];
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) reject("Submit 1-50 visual reviews.");
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => !fields.includes(key))
      || !["reviewed", "not_material", "unresolved"].includes(item.status)
      || typeof item.note !== "string" || !item.note.trim() || item.note.length > 4000
      || typeof item.element_id !== "string" || !item.element_id || item.element_id.length > 512 || ids.has(item.element_id)) reject("Invalid or duplicate visual review fields.");
    ids.add(item.element_id);
    if (item.status === "reviewed") {
      if (typeof item.reviewed_text !== "string" || !item.reviewed_text.trim() || item.reviewed_text.length > 16000
        || !["visual_transcription", "visual_description"].includes(item.text_origin)) reject("Reviewed assets require bounded text and its visual origin.");
    } else if (item.reviewed_text !== undefined || item.text_origin !== undefined) reject("Only a reviewed asset can publish visual text.");
  }
  return withRegistryLock(root, async () => {
    const s = await load(root, source), version = request.version as any;
    assertCanonicalWriterAvailable(s.record);
    if (!samePublicationVersion(version, s.version)
      || request.location_map_sha256 !== s.p.locationMapSha256) reject("Visual review version changed; refresh the queue.");
    const mappings = [];
    const environmentCurrent = createWriterEnvironmentValidator();
    let changed = false;
    for (const item of items) {
      const target = s.items.find(({ item: occurrence }: any) => occurrence.elementId === item.element_id);
      if (!target) reject("Visual element does not belong to this source version.");
      if (s.p.sourceContainer === 'xlsx' && item.status !== 'unresolved'
        && (!item.mapping || !['image', 'chart'].includes(s.map.xlsxInventory.visuals.find((v: any) => v.elementId === target.item.elementId)?.kind))) reject('XLSX visual completion requires supported verified viewing/mapping; use an eligible embedded image or a Calc derivative, or retain unresolved.');
      if (item.mapping !== undefined && (s.record.format !== "docx" && s.p.sourceContainer !== "xlsx" || item.status === "unresolved")) reject("Mapping is only accepted for resolved DOCX/XLSX visual decisions.");
      const mapping = (s.record.format === "docx" || s.p.sourceContainer === "xlsx") && item.status !== "unresolved"
        ? await prepareVisualMapping(root, item.mapping, s.version.sourceSha256, target.item, path.dirname(s.mapPath), target.asset,
          (s.map.docxInventory ?? s.map.xlsxInventory).visuals.find((v: any) => v.elementId === target.item.elementId), environmentCurrent) : undefined;
      if (mapping) mappings.push(mapping);
      const review = { status: item.status, note: item.note, ...(mapping ? { mapping: mapping.review } : {}), ...(item.status === "reviewed" ? {
        text: (item.reviewed_text as string).replace(/\r\n?/g, "\n"), textOrigin: item.text_origin,
      } : {}) };
      if (JSON.stringify(target.item.review) !== JSON.stringify(review)) changed = true;
      target.item.review = review;
      (target as any).evidenceUnavailable = false;
    }
    if (!changed) return { source, version: s.version, locationMapSha256: s.p.locationMapSha256, ...counts(s.items), unchanged: true };
    const base = s.map.visualBase ?? { parsedTextPath: s.p.parsedTextPath, sha256: s.p.canonicalTextSha256 };
    if (typeof base.parsedTextPath !== "string" || path.posix.dirname(base.parsedTextPath) !== path.posix.dirname(s.p.locationMapPath)) reject("Invalid visual extraction base.");
    const basePath = await safeProjectFile(root, base.parsedTextPath);
    const original = await fs.readFile(basePath, "utf8");
    if (hash(original) !== base.sha256) reject("Original extraction changed; re-extract this source.");
    let text = original;
    const entries = s.map.entries.filter((entry: any) => !["visual-review", "alternative-result"].includes(entry.kind));
    for (const alternative of s.map.alternativeResults ?? []) {
      text = text.replace(/\n*$/, "") + "\n\n";
      const start = text.split("\n").length;
      text += alternative.block + "\n";
      entries.push({ ...alternative.metadata, parsedTextLineStart: start,
        parsedTextLineEnd: start + alternative.block.split("\n").length - 1 });
    }
    for (const { item } of s.items) {
      if (item.review?.status !== "reviewed") continue;
      text = text.replace(/\n*$/, "") + "\n\n";
      const start = text.split("\n").length;
      const { review: saved, ...location } = item;
      const block = `[Agent visual ${saved.textOrigin === "visual_transcription" ? "transcription" : "description"}: ${item.sourceLocation}]\n${saved.text}`;
      text += block + "\n";
      entries.push({ ...location, kind: "visual-review", textOrigin: saved.textOrigin,
        parsedTextLineStart: start, parsedTextLineEnd: start + block.split("\n").length - 1 });
    }
    const canonicalSha = hash(text), id = randomUUID(), directory = path.dirname(s.mapPath);
    const canonicalPath = path.join(directory, `parsed-text.${id}.txt`), mapPath = path.join(directory, `location-map.${id}.json`);
    s.map = { ...s.map, visualBase: base, parsedTextPath: path.relative(root, canonicalPath).split(path.sep).join("/"), canonicalTextSha256: canonicalSha, entries };
    if (!validVisualMap(s.map)) reject("Visual publication produced invalid locations.");
    const mapText = JSON.stringify(s.map, null, 2) + "\n", mapSha = hash(mapText);
    for (const mapping of mappings) {
      for (const [from, to, expected] of mapping.files) {
        try { await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL); }
        catch (error: any) { if (error.code !== "EEXIST") throw error; }
        if (await fileSha256(await safeProjectFile(root, path.relative(root, to).split(path.sep).join("/"))) !== expected) reject("DOCX derivative snapshot changed during publication.");
      }
    }
    // Immutable snapshots are published by a single registry pointer replacement.
    // A failure leaves the previous canonical text, locations and review intact.
    await fs.writeFile(canonicalPath, text, { encoding: "utf8", flag: "wx" });
    await fs.writeFile(mapPath, mapText, { encoding: "utf8", flag: "wx" });
    if (await fileSha256(await safeProjectFile(root, source)) !== s.version.sourceSha256
      || await fileSha256(s.mapPath) !== request.location_map_sha256 || await fileSha256(basePath) !== base.sha256) reject("An input changed during visual publication; refresh the queue.");
    const finalEnvironmentCurrent = createWriterEnvironmentValidator();
    if (s.record.format === "docx" || s.p.sourceContainer === "xlsx") for (const entry of s.items) {
      const { item } = entry;
      if ((entry as any).evidenceUnavailable) continue; // Preserve previously unavailable evidence; only a new loss aborts publication.
      const mapping = item.review?.mapping;
      if (mapping && (await Promise.all(docxMappingEvidence(mapping).map(async ([file, sha]) => await fileSha256(await safeProjectFile(root, file)) === sha))).some(ok => !ok)) reject("Visual snapshot changed during visual publication; previous reviews were preserved.");
      if (mapping?.method === "agent_visual" && mappings.some(prepared => prepared.review === mapping)
        && !await finalEnvironmentCurrent(JSON.parse(await fs.readFile(await safeProjectFile(root, mapping.manifestPath), "utf8")))) reject("Writer environment changed during visual publication; previous reviews were preserved.");
    }
    s.p.parsedTextPath = path.relative(root, canonicalPath).split(path.sep).join("/");
    s.p.locationMapPath = path.relative(root, mapPath).split(path.sep).join("/");
    s.p.canonicalTextSha256 = canonicalSha;
    s.p.characterCount = text.length;
    s.p.lineCount = text.replace(/\n$/, "").split("\n").length;
    s.p.estimatedTokenCount = Math.max(1, Math.ceil(text.length / 4));
    s.p.locationMapSha256 = mapSha;
    if (s.p.sourceContainer === 'xlsx') s.p.xlsxInventoryBinding = {
      version: 1, sourceSha256: s.version.sourceSha256, canonicalTextSha256: s.p.canonicalTextSha256, locationMapSha256: s.p.locationMapSha256,
    };
    if (s.record.format === "docx") s.p.docxInventoryBinding = {
      version: 5, sourceSha256: s.version.sourceSha256, canonicalTextSha256: canonicalSha, locationMapSha256: mapSha,
    };
    s.p.visualCoverage = { sourceSha256: s.version.sourceSha256, canonicalTextSha256: canonicalSha, locationMapSha256: mapSha, ...counts(s.items, true) };
    if (s.p.coverage?.sourceSha256 === s.version.sourceSha256) {
      const resolved = s.p.visualCoverage.resolvedCount === s.p.visualCoverage.occurrenceCount;
      s.p.coverage = { ...s.p.coverage, canonicalTextSha256: canonicalSha, locationMapSha256: mapSha,
        domains: s.p.coverage.domains.map((d: any) => d.id !== "visuals" ? d : {
          ...d, scanned: true, presence: s.items.length ? "present" : "absent",
          status: resolved ? "reviewed" : "pending", capabilities: ["detect", "extract", "verify"],
          basis: "Versioned occurrence review; semantic decisions are agent reported.",
          note: "Coverage follows the existing visual review queue.",
        }) };
    }
    const refreshError = await saveSourceRegistry(root, s.registry);
    return { source, version: await currentSourceVersion(root, source, s.record), locationMapSha256: mapSha,
      ...counts(s.items), ...(refreshError ? { refreshError } : {}) };
  });
}


interface OptionalReviewItem {
  itemId: string; sourceVersion: string; contextId: string; location: string; finding: string; findingFingerprint: string;
  proposalDecision?: { status: "declined"; sourceVersion: string; contextId: string; findingFingerprint: string; decidedAt: string; requestQuote: string };
}
function optionalReviewItems(record: any): OptionalReviewItem[] {
  const items = record.optionalReviewItems === undefined ? [] : record.optionalReviewItems;
  const object = (value: any) => value && typeof value === "object" && !Array.isArray(value);
  const text = (value: any, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
  if (!Array.isArray(items) || items.some((item: any) => {
    if (!object(item) || Object.keys(item).some(key => !["itemId", "sourceVersion", "contextId", "location", "finding", "findingFingerprint", "proposalDecision"].includes(key))
      || !/^proposal-[a-f0-9]{64}$/.test(item.itemId) || !/^v[1-9]\d*$/.test(item.sourceVersion) || !record.versions[item.sourceVersion]
      || !text(item.contextId, 128) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(item.contextId)
      || !text(item.location, 512) || !text(item.finding, 4000)
      || item.findingFingerprint !== hash(JSON.stringify([item.location, item.finding]))
      || item.itemId !== `proposal-${hash(JSON.stringify([record.sourceId, item.sourceVersion, item.contextId, item.findingFingerprint]))}`) return true;
    const decision = item.proposalDecision;
    return decision !== undefined && (!object(decision)
      || Object.keys(decision).some(key => !["status", "sourceVersion", "contextId", "findingFingerprint", "decidedAt", "requestQuote"].includes(key))
      || decision.status !== "declined" || decision.sourceVersion !== item.sourceVersion || decision.contextId !== item.contextId
      || decision.findingFingerprint !== item.findingFingerprint || typeof decision.decidedAt !== "string"
      || !Number.isFinite(Date.parse(decision.decidedAt)) || !text(decision.requestQuote, 4000));
  })) reject("Invalid optional review item history.");
  if (new Set(items.map((item: OptionalReviewItem) => item.itemId)).size !== items.length) reject("Duplicate optional review item identity.");
  return items;
}

/** Suggestions never modify mandatory coverage, canonical text or domain completion. */
export async function submitOptionalReview(root: string, source: string, request: Record<string, unknown>) {
  const declining = request.status === "declined";
  const fields = declining ? ["version", "status", "item_id", "request_quote"] : ["version", "status", "context_id", "location", "finding"];
  if (!["suggested", "declined"].includes(String(request.status)) || Object.keys(request).some(key => !fields.includes(key))) reject("Use an optional suggestion or its explicit user decline, without review result fields.");
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), record = registry.sources[source];
    if (!record || registry.unresolvedIdentities[source] || record.format === "pdf") reject("Use a registered non-PDF source; PDF proposals retain their existing page contract.");
    const version = await currentSourceVersion(root, source, record);
    if (!samePublicationVersion(request.version as any, version) || version.sourceSha256 !== record.sourceSha256) reject("Source changed; reload the current review version.");
    const items = optionalReviewItems(record);
    let item: OptionalReviewItem | undefined;
    if (declining) {
      item = items.find(item => item.itemId === request.item_id && item.sourceVersion === record.currentVersion);
      if (!item || typeof request.request_quote !== "string" || !request.request_quote.trim() || request.request_quote.length > 4000) return reject("Decline requires a current optional proposal and the exact user request; mandatory items cannot be declined.");
      if (item.proposalDecision) return { source, version, item, unchanged: true };
      item.proposalDecision = { status: "declined", sourceVersion: item.sourceVersion, contextId: item.contextId,
        findingFingerprint: item.findingFingerprint, decidedAt: new Date().toISOString(), requestQuote: request.request_quote as string };
    } else {
      if (typeof request.context_id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(request.context_id)
        || typeof request.location !== "string" || !request.location.trim() || request.location.length > 512
        || typeof request.finding !== "string" || !request.finding.trim() || request.finding.length > 4000) reject("Suggestion requires a context, exact location and bounded finding.");
      const location = request.location as string, finding = (request.finding as string).trim(), contextId = request.context_id as string;
      const lines = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(location);
      const canonical = await inspectCanonicalTextReadiness(root, source);
      if (!samePublicationVersion(canonical.version, version) || (lines
        ? Number(lines[1]) > Number(lines[2] ?? lines[1]) || Number(lines[2] ?? lines[1]) > canonical.lines.length
        : !canonical.entries.some(entry => entry.sourceLocation === location))) reject("Suggestion location is not in the current canonical source.");
      const findingFingerprint = hash(JSON.stringify([location, finding]));
      const itemId = `proposal-${hash(JSON.stringify([record.sourceId, record.currentVersion, contextId, findingFingerprint]))}`;
      item = items.find(item => item.itemId === itemId);
      if (item) return { source, version, item, unchanged: true };
      item = { itemId, sourceVersion: record.currentVersion, contextId, location, finding, findingFingerprint };
      items.push(item);
    }
    if (!samePublicationVersion(await currentSourceVersion(root, source, record), version)) reject("Source changed during proposal publication.");
    record.optionalReviewItems = items;
    await saveSourceRegistry(root, registry, { reconcileProcessing: false });
    return { source, version, item };
  });
}

export async function getOptionalReview(root: string, source: string, options: { context_id?: unknown; view?: unknown; cursor?: unknown; limit?: unknown; status?: unknown }) {
  const registry = await readSourceRegistry(root), record = registry.sources[source];
  if (!record || registry.unresolvedIdentities[source]) reject("Use a registered source with resolved identity.");
  const version = await currentSourceVersion(root, source, record);
  if (version.sourceSha256 !== record.sourceSha256) reject("Source changed; wait for registration.");
  const context = options.context_id ?? "general", history = options.view === "history", limit = options.limit ?? 20;
  if (typeof context !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(context)
    || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 50) reject("Invalid optional review context or limit.");
  if (options.view !== undefined && !["work", "history"].includes(String(options.view))
    || options.status !== undefined && !["pending", "unresolved", "all"].includes(String(options.status))) reject("Invalid optional review filter.");
  const items = optionalReviewItems(record).filter(item => item.contextId === context
    && (history ? Boolean(item.proposalDecision) || item.sourceVersion !== record.currentVersion : options.status !== "unresolved" && !item.proposalDecision && item.sourceVersion === record.currentVersion));
  const revision = hash(JSON.stringify([version, context, history, options.status ?? "pending", items]));
  let offset = 0;
  if (options.cursor !== undefined) {
    if (typeof options.cursor !== "string" || !new RegExp(`^${revision}:[0-9]{1,10}$`).test(options.cursor)) reject("Optional review queue changed; restart without a cursor.");
    offset = Number((options.cursor as string).split(":")[1]);
    if (offset > items.length) reject("Optional review cursor is outside its bounds.");
  }
  const selected = items.slice(offset, offset + Number(limit));
  return { source, version, queueRevision: revision, itemType: "proposal", items: selected.map(item => ({ ...item, required: false, status: item.proposalDecision ? "declined" : "suggested" })),
    nextCursor: offset + selected.length < items.length ? `${revision}:${offset + selected.length}` : null };
}
