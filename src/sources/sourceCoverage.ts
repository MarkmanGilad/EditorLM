import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { currentExtractionVersion, coverageAdapter, coverageDomains, validCoverage, sourceCoverageComplete, currentXlsxInventoryBinding } from "../shared/sourceCoverage.js";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { currentSourceVersion, fileSha256, readSourceRegistry, RegistryError, safeProjectFile, saveSourceRegistry, withRegistryLock } from "./sourceRegistry.js";
import { validPageBounds } from "../shared/locationMap.js";
import { validDocxInventory } from "../shared/visualSourceContract.js";
import { validXlsxExtractionMap } from "../shared/xlsxInventory.js";
import { validPdfPageInventory } from "../shared/pdfReview.js";

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const reject = (message: string): never => { throw new RegistryError(message); };
const text = (v: any, max = 4000): v is string => typeof v === "string" && !!v.trim() && v.length <= max;
const relative = (root: string, file: string) => path.relative(root, file).split(path.sep).join("/");

/** Structured submission; never executes an agent command or reads an arbitrary source for it. */
export async function submitSourceCoverage(root: string, source: string, request: any) {
  if (canonicalEvidenceSourcePath(source, await readProjectLayoutVersion(root)) !== source) reject("Use an exact registered evidence source path.");
  if (!request || Object.keys(request).some(k => !["submission_id", "version", "location_map_sha256", "scope", "tool", "domains", "results", "derivative"].includes(k))
    || !text(request.submission_id, 100) || !/^[a-zA-Z0-9_-]+$/.test(request.submission_id)
    || !Array.isArray(request.domains) || !Array.isArray(request.results) || request.results.length > 100
    || Buffer.byteLength(JSON.stringify(request)) > 1000000) reject("Invalid bounded coverage submission.");
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root), record = registry.sources[source];
    if (!record) reject("Source is not registered; wait for local registration.");
    const p = record.lastProcessed ?? {}, actual = await currentSourceVersion(root, source, record);
    if (!currentXlsxInventoryBinding(record, source)) reject("Re-extract this XLSX source with editorlm_extract_source before submitting coverage; its visual inventory is missing or obsolete.");
    const requestSha = sha(JSON.stringify(request));
    const prior = p.coverageSubmissions?.[request.submission_id];
    if (prior) {
      if (prior !== requestSha) reject("Submission ID already belongs to different content.");
      if (actual.sourceSha256 !== record.sourceSha256 || actual.canonicalTextSha256 !== p.canonicalTextSha256
        || p.locationMapPath && await fileSha256(await safeProjectFile(root, p.locationMapPath)) !== p.locationMapSha256) reject("Published inputs changed; reprocess before retrying.");
      return { source, version: actual, unchanged: true, coverageComplete: sourceCoverageComplete(record, source) };
    }
    if (actual.sourceSha256 !== record.sourceSha256 || actual.sourceSha256 !== request.version?.sourceSha256
      || actual.canonicalTextSha256 !== request.version?.canonicalTextSha256
      || actual.canonicalTextSha256 !== (p.canonicalTextSha256 ?? null)
      || (p.locationMapSha256 ?? null) !== request.location_map_sha256) reject("Source, canonical text or coverage version changed; refresh source status.");
    let canonical = actual.canonicalTextSha256 ? await fs.readFile(await safeProjectFile(root, p.parsedTextPath ?? source), "utf8") : "";
    if (actual.canonicalTextSha256 && sha(canonical) !== actual.canonicalTextSha256) reject("Canonical input changed during reading.");
    let map: any = { schemaVersion: 4, sourcePath: source, format: record.format, entries: [] };
    if (p.locationMapPath) {
      const mapFile = await safeProjectFile(root, p.locationMapPath);
      const mapBytes = await fs.readFile(mapFile);
      if (sha(mapBytes) !== p.locationMapSha256) reject("Location map changed.");
      map = JSON.parse(mapBytes.toString("utf8"));
      if (source.toLowerCase().endsWith('.xlsx') && !validXlsxExtractionMap(map, true)) reject("A current valid XLSX inventory is required; re-extract before coverage submission.");
      if (record.format === "docx" && !validDocxInventory(map.docxInventory, actual.sourceSha256)) reject("A current valid DOCX inventory is required; re-extract before coverage submission.");
      if (!validPageBounds(map) || map.sourcePath !== source) reject("Invalid source locations.");
    }
    const previous = p.coverage;
    if (record.format === "pdf") {
      if (!validPdfPageInventory(map.pdfInventory, actual.sourceSha256)) reject("Refresh PDF inventory through current extraction or OCR completion before submitting coverage.");
      if (map.pdfInventory.gaps.some((gap: any) => !["appearance_requires_visual_review", "attachment_not_processed"].includes(gap.reason))
        && !request.domains.some((domain: any) => domain.id === "pdf-uninterpreted-content" && domain.domain === "appearance")) {
        reject("Keep the pdf-uninterpreted-content coverage gap independently of physical-page appearance review.");
      }
    }
    if (record.format === "docx" && !validDocxInventory(map.docxInventory, actual.sourceSha256)) {
      reject("Re-extract DOCX with editorlm_extract_source before submitting coverage; a current valid DOCX inventory is required.");
    }
    if (!currentExtractionVersion(record)) reject(`Re-extract ${record.format.toUpperCase()} with editorlm_extract_source before submitting coverage; current extraction is required.`);
    if (record.format === "html" && previous && previous.adapter !== coverageAdapter("html")) {
      reject("Re-extract HTML with editorlm_extract_source before submitting coverage from an obsolete adapter.");
    }
    for (const d of previous?.domains ?? []) {
      if (!request.domains.some((n: any) => n.id === d.id && n.domain === d.domain)) reject("Keep every existing coverage item; resolve it or retain its gap.");
    }
    const ids = new Set<string>();
    for (const r of request.results) {
      if (!r || Object.keys(r).some(k => !["id", "domain_id", "source_location", "location_basis", "text", "verification", "limitations"].includes(k))
        || !text(r.id, 100) || ids.has(r.id) || !text(r.source_location, 512) || !text(r.location_basis)
        || !text(r.text, 64000) || !text(r.verification) || !text(r.limitations)
        || !request.domains.some((d: any) => d.id === r.domain_id && d.status === "reviewed" && d.presence === "present")) reject("Invalid alternative result or coverage reference.");
      ids.add(r.id);
      let location: any = {};
      if ([5, 6, 7].includes(map.schemaVersion)) {
        const found = [...map.entries, ...map.visualAssets.flatMap((a: any) => a.occurrences)].find((e: any) => e.sourceLocation === r.source_location);
        if (r.source_location !== "document" && !found) reject("Use an existing slide/cell location or document with a limitation.");
        if (found) {
          const { unitKind, unitIndex, elementId, outputIndex, sourcePart, structuralPath, story } = found;
          location = map.schemaVersion === 7 ? { ...found } : { unitKind, unitIndex, elementId, ...(outputIndex ? { outputIndex } : {}), ...(sourcePart ? { sourcePart, structuralPath, story } : {}) };
        }
        map.visualBase ??= { parsedTextPath: p.parsedTextPath, sha256: p.canonicalTextSha256 };
      }
      canonical = canonical.replace(/\n*$/, "") + (canonical ? "\n\n" : "");
      const start = canonical.split("\n").length;
      const block = `[Agent alternative result: ${r.source_location}]\n${r.text.replace(/\r\n?/g, "\n")}\n[Verification basis: ${r.verification}; limitations: ${r.limitations}]`;
      canonical += block + "\n";
      const metadata = { ...location, sourceLocation: r.source_location, kind: "alternative-result", textOrigin: "agent_alternative",
        provenance: { ...r, text: undefined, tool: request.tool, submissionId: request.submission_id } };
      map.entries.push({ ...metadata,
        parsedTextLineStart: start, parsedTextLineEnd: start + block.split("\n").length - 1,
      });
      if ([5, 6, 7].includes(map.schemaVersion)) map.alternativeResults = [...(map.alternativeResults ?? []), { block, metadata }];
    }
    for (const d of request.domains) {
      const old = previous?.domains?.find((x: any) => x.id === d.id);
      if (d.status === "reviewed" && d.presence === "present" && old?.status !== "reviewed"
        && !request.results.some((r: any) => r.domain_id === d.id)
        && !d.canonicalRanges?.length) reject("A reviewed present domain needs published result text or checked canonical ranges.");
      if (d.canonicalRanges !== undefined) {
        const count = canonical ? canonical.replace(/\n$/, "").split("\n").length : 0;
        if (!Array.isArray(d.canonicalRanges) || !d.canonicalRanges.length || d.canonicalRanges.length > 100
          || d.canonicalRanges.some((r: any) => !Array.isArray(r) || r.length !== 2 || !Number.isSafeInteger(r[0]) || !Number.isSafeInteger(r[1]) || r[0] < 1 || r[1] < r[0] || r[1] > count)) reject("Invalid checked canonical ranges.");
      }
    }
    const c = { schemaVersion: 1, adapter: coverageAdapter(record.format), sourceSha256: actual.sourceSha256,
      canonicalTextSha256: actual.canonicalTextSha256 || request.results.length ? sha(canonical) : null, locationMapSha256: p.locationMapSha256 ?? null,
      scope: request.scope, tool: request.tool, domains: request.domains.map((d: any) => ({
        ...previous?.domains?.find((old: any) => old.id === d.id), ...d,
        decisionTool: request.tool, decisionSubmission: request.submission_id,
      })) };
    if (!validCoverage(c, record.format)) reject(`Invalid coverage. Required domains: ${(coverageDomains[record.format] ?? coverageDomains.opaque!).join(", ")}. Unknown content cannot be marked absent or not material.`);
    const directory = p.locationMapPath?.startsWith(".editorlm/processed/")
      ? path.dirname(path.join(root, p.locationMapPath))
      : path.join(root, ".editorlm", "processed", `coverage-${sha(source).slice(0, 20)}`);
    const rootReal = await fs.realpath(root);
    let ancestor = directory;
    while (true) {
      try {
        const resolved = await fs.realpath(ancestor);
        if (path.relative(rootReal, resolved) !== path.relative(root, ancestor)) reject("Publication directory must not alias another path.");
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    await fs.mkdir(directory, { recursive: true });
    const real = await fs.realpath(directory);
    if (path.relative(rootReal, real).startsWith("..") || path.isAbsolute(path.relative(rootReal, real))) reject("Publication directory escapes project.");
    let derivative: any;
    if (request.derivative !== undefined) {
      const d = request.derivative;
      if (!d || Object.keys(d).some(k => !["path", "sha256"].includes(k)) || !text(d.path) || !d.path.startsWith(".editorlm/tmp/")) reject("Derivative must be a managed temporary file.");
      const file = await safeProjectFile(root, d.path);
      if (!relative(rootReal, file).startsWith(".editorlm/tmp/")) reject("Derivative must resolve inside the managed temporary directory.");
      if ((await fs.stat(file)).size > 25000000) reject("Derivative exceeds 25 MB.");
      const bytes = await fs.readFile(file);
      if (sha(bytes) !== d.sha256) reject("Derivative hash changed.");
      const target = path.join(directory, `derivative.${randomUUID()}`);
      await fs.writeFile(target, bytes, { flag: "wx" });
      derivative = { path: relative(root, target), sha256: d.sha256, sourceSha256: actual.sourceSha256,
        submissionId: request.submission_id, tool: request.tool };
    }
    let canonicalPath = p.parsedTextPath, mapPath = p.locationMapPath;
    if (request.results.length) {
      const id = randomUUID();
      canonicalPath = relative(root, path.join(directory, `parsed-text.${id}.txt`));
      mapPath = relative(root, path.join(directory, `location-map.${id}.json`));
      map = { ...map, sourceSha256: actual.sourceSha256, canonicalTextSha256: c.canonicalTextSha256, parsedTextPath: canonicalPath };
      if (!validPageBounds(map)) reject("Invalid alternative locations.");
      const serialized = JSON.stringify(map, null, 2) + "\n";
      c.locationMapSha256 = sha(serialized);
      await fs.writeFile(path.join(root, canonicalPath), canonical, { flag: "wx" });
      await fs.writeFile(path.join(root, mapPath), serialized, { flag: "wx" });
    }
    const finalVersion = await currentSourceVersion(root, source, record);
    if (JSON.stringify(finalVersion) !== JSON.stringify(actual)
      || p.locationMapPath && await fileSha256(await safeProjectFile(root, p.locationMapPath)) !== p.locationMapSha256) reject("Input changed during publication; previous registry preserved.");
    record.lastProcessed = { ...p, sourceSha256: actual.sourceSha256, canonicalTextSha256: c.canonicalTextSha256,
      ...(canonicalPath ? { parsedTextPath: canonicalPath } : {}), ...(mapPath ? { locationMapPath: mapPath, locationMapSha256: c.locationMapSha256 } : {}),
      coverage: c, coverageSubmissions: { ...p.coverageSubmissions, [request.submission_id]: requestSha },
      ...(derivative ? { derivatives: [...(p.derivatives ?? []), derivative] } : {}),
      characterCount: canonical.length, lineCount: canonical ? canonical.replace(/\n$/, "").split("\n").length : 0, estimatedTokenCount: Math.ceil(canonical.length / 4) };
    if (([5, 6, 7].includes(map.schemaVersion) || p.pdfInventoryVersion === 1) && p.visualCoverage) record.lastProcessed.visualCoverage = {
      ...p.visualCoverage, canonicalTextSha256: c.canonicalTextSha256, locationMapSha256: c.locationMapSha256,
    };
    if (p.sourceContainer === "xlsx") record.lastProcessed.xlsxInventoryBinding = {
      version: 1, sourceSha256: c.sourceSha256, canonicalTextSha256: c.canonicalTextSha256, locationMapSha256: c.locationMapSha256,
    };
    if (record.format === "docx") record.lastProcessed.docxInventoryBinding = {
      version: 5, sourceSha256: actual.sourceSha256, canonicalTextSha256: c.canonicalTextSha256,
      locationMapSha256: c.locationMapSha256,
    };
    record.lastAttempt = { at: new Date().toISOString(), outcome: "processed" };
    if (record.navigation && (c.canonicalTextSha256 !== actual.canonicalTextSha256 || !sourceCoverageComplete(record, source))) {
      record.navigation.complete = false; record.navigation.stale = true;
    }
    const refreshError = await saveSourceRegistry(root, registry);
    return { source, version: { sourceSha256: actual.sourceSha256, canonicalTextSha256: c.canonicalTextSha256 }, locationMapSha256: c.locationMapSha256,
      coverageComplete: sourceCoverageComplete(record, source), verification: "agent_reported_not_mechanically_proven", ...(refreshError ? { refreshError } : {}) };
  });
}
