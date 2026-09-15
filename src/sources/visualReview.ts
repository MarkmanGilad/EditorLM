import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { validVisualMap } from "../shared/visualSourceContract.js";
import { currentSourceVersion, fileSha256, readSourceRegistry, RegistryError, safeProjectFile, saveSourceRegistry, withRegistryLock } from "./sourceRegistry.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const reject = (message: string): never => { throw new RegistryError(message); };
const statuses = ["pending", "reviewed", "not_material", "unresolved"];

async function load(root: string, source: string) {
  if (canonicalEvidenceSourcePath(source, await readProjectLayoutVersion(root)) !== source) reject("Use an exact registered evidence source path.");
  const registry = await readSourceRegistry(root), record = registry.sources[source], p = record?.lastProcessed;
  if (!record || !["pptx", "notebook"].includes(record.format) || !p?.locationMapPath?.startsWith(".editorlm/processed/")) reject("Extract the source with visual locations first.");
  const version = await currentSourceVersion(root, source, record);
  if (version.sourceSha256 !== record.sourceSha256 || p.sourceSha256 !== version.sourceSha256 || p.canonicalTextSha256 !== version.canonicalTextSha256) reject("Source or canonical text changed; re-extract before visual review.");
  const mapPath = await safeProjectFile(root, p.locationMapPath);
  if (await fileSha256(mapPath) !== p.locationMapSha256) reject("Visual locations changed; re-extract this source.");
  const map = JSON.parse(await fs.readFile(mapPath, "utf8"));
  if (!validVisualMap(map) || map.sourcePath !== source || map.format !== record.format || map.sourceSha256 !== version.sourceSha256 || map.canonicalTextSha256 !== version.canonicalTextSha256) reject("Invalid or stale visual locations.");
  const items = map.visualAssets.flatMap((asset: any) => asset.occurrences.map((item: any) => ({ asset, item })));
  for (const { item } of items) {
    if (!statuses.includes(item.review?.status ?? "pending")) reject("Invalid visual review state.");
  }
  return { registry, record, p, version, mapPath, map, items };
}

function counts(items: Array<{ item: any }>) {
  const result = { occurrenceCount: items.length, resolvedCount: 0, pendingCount: 0, unresolvedCount: 0 };
  for (const { item } of items) {
    const status = item.review?.status ?? "pending";
    if (status === "reviewed" || status === "not_material") result.resolvedCount++;
    else if (status === "unresolved") result.unresolvedCount++;
    else result.pendingCount++;
  }
  return result;
}

export async function getVisualReview(root: string, source: string, cursor?: unknown, limit: unknown = 20) {
  if (!Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 50) reject("Visual queue limit must be 1-50.");
  const state = await load(root, source);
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
    if (parts[0] !== state.p.locationMapSha256) reject("Visual queue changed; restart without a cursor.");
    offset = Number(parts[1]);
  }
  if (offset > state.items.length) reject("Visual queue cursor is outside its bounds.");
  const items = [];
  let bytes = 0;
  for (const { asset, item } of state.items.slice(offset, offset + Number(limit))) {
    const old = previous.get(`${asset.id}:${item.elementId}`);
    const reusable = old && old.item.contextSha256 === item.contextSha256 && old.item.sourceLocation === item.sourceLocation;
    const row = { assetId: asset.id, mimeType: asset.mimeType, assetSha256: asset.sha256, ...item, status: item.review?.status ?? "pending",
      ...(reusable && !item.review ? { previousReview: { ...old.item.review, canonicalTextSha256: old.canonicalTextSha256, requiresContextCheck: true } } : {}) };
    const size = Buffer.byteLength(JSON.stringify(row));
    if (items.length && bytes + size > 250000) break;
    items.push(row); bytes += size;
  }
  const next = offset + items.length;
  return { source, version: state.version, locationMapSha256: state.p.locationMapSha256, ...counts(state.items), items,
    nextCursor: next < state.items.length ? `${state.p.locationMapSha256}:${next}` : null };
}

export async function submitVisualReview(root: string, source: string, request: Record<string, unknown>) {
  const fields = ["element_id", "status", "note", "reviewed_text", "text_origin"];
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
    if (!version || version.sourceSha256 !== s.version.sourceSha256 || version.canonicalTextSha256 !== s.version.canonicalTextSha256
      || request.location_map_sha256 !== s.p.locationMapSha256) reject("Visual review version changed; refresh the queue.");
    let changed = false;
    for (const item of items) {
      const target = s.items.find(({ item: occurrence }: any) => occurrence.elementId === item.element_id);
      if (!target) reject("Visual element does not belong to this source version.");
      const review = { status: item.status, note: item.note, ...(item.status === "reviewed" ? {
        text: (item.reviewed_text as string).replace(/\r\n?/g, "\n"), textOrigin: item.text_origin,
      } : {}) };
      if (JSON.stringify(target.item.review) !== JSON.stringify(review)) changed = true;
      target.item.review = review;
    }
    if (!changed) return { source, version: s.version, locationMapSha256: s.p.locationMapSha256, ...counts(s.items), unchanged: true };
    const base = s.map.visualBase ?? { parsedTextPath: s.p.parsedTextPath, sha256: s.p.canonicalTextSha256 };
    if (typeof base.parsedTextPath !== "string" || path.posix.dirname(base.parsedTextPath) !== path.posix.dirname(s.p.locationMapPath)) reject("Invalid visual extraction base.");
    const basePath = await safeProjectFile(root, base.parsedTextPath);
    const original = await fs.readFile(basePath, "utf8");
    if (hash(original) !== base.sha256) reject("Original extraction changed; re-extract this source.");
    let text = original;
    const entries = s.map.entries.filter((entry: any) => entry.kind !== "visual-review");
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
    // Immutable snapshots are published by a single registry pointer replacement.
    // A failure leaves the previous canonical text, locations and review intact.
    await fs.writeFile(canonicalPath, text, { encoding: "utf8", flag: "wx" });
    await fs.writeFile(mapPath, mapText, { encoding: "utf8", flag: "wx" });
    if (await fileSha256(await safeProjectFile(root, source)) !== s.version.sourceSha256
      || await fileSha256(s.mapPath) !== request.location_map_sha256 || await fileSha256(basePath) !== base.sha256) reject("An input changed during visual publication; refresh the queue.");
    s.p.parsedTextPath = path.relative(root, canonicalPath).split(path.sep).join("/");
    s.p.locationMapPath = path.relative(root, mapPath).split(path.sep).join("/");
    s.p.canonicalTextSha256 = canonicalSha;
    s.p.characterCount = text.length;
    s.p.lineCount = text.replace(/\n$/, "").split("\n").length;
    s.p.estimatedTokenCount = Math.max(1, Math.ceil(text.length / 4));
    s.p.locationMapSha256 = mapSha;
    s.p.visualCoverage = { sourceSha256: s.version.sourceSha256, canonicalTextSha256: canonicalSha, locationMapSha256: mapSha, ...counts(s.items) };
    const refreshError = await saveSourceRegistry(root, s.registry);
    return { source, version: { sourceSha256: s.version.sourceSha256, canonicalTextSha256: canonicalSha }, locationMapSha256: mapSha,
      ...counts(s.items), ...(refreshError ? { refreshError } : {}) };
  });
}
