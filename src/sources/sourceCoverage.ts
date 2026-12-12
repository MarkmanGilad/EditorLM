import { assertCanonicalWriterAvailable } from "./sourceRegistry.js";
import { synchronizePublishedSourceState } from "./sourceStatePublication.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { currentExtractionVersion, coverageAdapter, coverageDomains, validCoverage, sourceCoverageComplete, currentXlsxInventoryBinding } from "../shared/sourceCoverage.js";
import { canonicalEvidenceSourcePath, readProjectLayoutVersion } from "../core/projectLayout.js";
import { samePublicationVersion, currentSourceVersion, fileSha256, readSourceRegistry, RegistryError, safeProjectFile, saveSourceRegistry, withRegistryLock } from "./sourceRegistry.js";
import { validPageBounds } from "../shared/locationMap.js";
import { validDocxInventory } from "../shared/visualSourceContract.js";
import { validXlsxExtractionMap } from "../shared/xlsxInventory.js";
import { validPdfPageInventory } from "../shared/pdfReview.js";
import { markdownImageDomains } from "../shared/markdownImages.js";
import { validateLinkedImageEvidence } from "./retainedVisualEvidence.js";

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
    assertCanonicalWriterAvailable(record);
    const p = record.lastProcessed ?? {}, actual = await currentSourceVersion(root, source, record);
    if (!currentXlsxInventoryBinding(record, source)) reject("Re-extract this XLSX source with editorlm_extract_source before submitting coverage; its visual inventory is missing or obsolete.");
    const requestSha = sha(JSON.stringify(request));
    const prior = p.coverageSubmissions?.[request.submission_id];
    if (prior) {
      if (prior.requestSha !== requestSha) reject("Submission ID already belongs to different content.");
      if (!samePublicationVersion(prior.version, actual) || actual.sourceSha256 !== record.sourceSha256 || actual.canonicalTextSha256 !== p.canonicalTextSha256
        || p.locationMapPath && await fileSha256(await safeProjectFile(root, p.locationMapPath)) !== p.locationMapSha256) reject("Published inputs changed; reprocess before retrying.");
      return { source, version: actual, unchanged: true, coverageComplete: sourceCoverageComplete(record, source) };
    }
    if (!samePublicationVersion(request.version, actual) || actual.sourceSha256 !== record.sourceSha256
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
    let imageDomains: any[] = [];
    if (record.format === "markdown") {
      const inventory = markdownImageDomains(await fs.readFile(await safeProjectFile(root, source), "utf8"), actual.sourceSha256);
      imageDomains = inventory.domains;
      p.markdownImageInventory = { version: 1, sourceSha256: actual.sourceSha256, ...inventory };
    } else if (record.format === "email") {
      if (map.emailInventory?.version !== 1 || !Array.isArray(map.emailInventory.images)) reject("Re-extract this email before publishing coverage.");
      imageDomains = map.emailInventory.images;
    } else if (record.format === "rtf") {
      if (map.rtfInventory?.version !== 4 || !Array.isArray(map.rtfInventory.images)) reject("Re-extract RTF with the current image inventory before publishing coverage.");
      imageDomains = map.rtfInventory.images;
    } else if (record.format === "html") {
      imageDomains = (map.htmlInventory?.objects ?? []).filter((item: any) => ["img", "image", "input"].includes(item.objectType));
    }
    const newlyResolvedImages: string[] = [];
    for (const image of imageDomains) {
      const decision = request.domains.find((d: any) => d.id === image.id && d.domain === image.domain);
      if (!decision || decision.presence !== "present" || decision.sourceLocation !== image.sourceLocation) reject("Keep every detected image as a separate located coverage item; extracted text cannot remove its review obligation.");
      if (["markdown-image-inventory-limit", "rtf-image-inventory-limit"].includes(image.id) && ["reviewed", "not_material"].includes(decision.status)) reject("The image inventory limit remains unresolved; do not attest unlisted image occurrences.");
      const imageResults = request.results.filter((r: any) => r.domain_id === image.id);
      if (imageResults.length > 1 || imageResults.some((r: any) => r.source_location !== image.sourceLocation)) reject("Publish one result at the detected location for each image occurrence.");
      const priorDecision = previous?.domains?.find((d: any) => d.id === image.id);
      if (["reviewed", "not_material"].includes(decision.status) && (!["reviewed", "not_material"].includes(priorDecision?.status)
        || request.results.some((r: any) => r.domain_id === image.id))) {
        if (!request.derivative) reject("An image review requires retained image or page-render evidence through derivative; missing or inaccessible images remain unresolved.");
        newlyResolvedImages.push(image.id);
      }
      if (decision.status === "reviewed" && priorDecision?.status !== "reviewed"
        && !request.results.some((r: any) => r.domain_id === image.id && r.source_location === image.sourceLocation)) reject("An image review requires its own located visual result; alt text or canonical ranges alone are insufficient.");
    }
    if (record.format === "pdf") {
      if (!validPdfPageInventory(map.pdfInventory, actual.sourceSha256)) reject("Refresh PDF inventory through current extraction or OCR completion before submitting coverage.");
      if (!map.pdfInventory.scanComplete || map.pdfInventory.gaps.some((g: any) => ["inventory_resource_limit", "inventory_worker_error", "attachment_scan_time_limit"].includes(g.reason))) {
        const technical = request.domains.find((d: any) => d.id === "pdf-inventory-incomplete");
        if (!technical || technical.domain !== "appearance" || technical.status !== "pending" || technical.scanned !== false || technical.presence !== "unknown")
          reject("Keep the technical PDF inventory gap pending; agent review does not complete a structural scan.");
        const appearance = request.domains.find((d: any) => d.id === "appearance");
        if (!map.pdfInventory.scanComplete && appearance && (["reviewed", "not_material"].includes(appearance.status) || appearance.scanned || appearance.presence === "absent"))
          reject("Incomplete PDF inventory cannot certify aggregate appearance coverage.");
      }
      if (map.pdfInventory.gaps.some((gap: any) => !["appearance_requires_visual_review", "attachment_not_processed", "attachment_scan_node_limit", "attachment_scan_depth_limit", "inventory_resource_limit", "inventory_worker_error", "attachment_scan_time_limit"].includes(gap.reason))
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
    const initialCanonicalLineCount = canonical ? canonical.replace(/\n$/, "").split("\n").length : 0;
    const lineEdits: Array<{ start: number; end: number; count: number }> = [];
    const remapRange = (range: number[], edit: { start: number; end: number; count: number }): number[] => {
      const delta = edit.count - (edit.end - edit.start + 1);
      if (range[1]! < edit.start) return range;
      if (range[0]! > edit.end) return [range[0]! + delta, range[1]! + delta];
      return [Math.min(range[0]!, edit.start), range[1]! > edit.end ? range[1]! + delta : edit.start + edit.count - 1];
    };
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
      const block = `[Agent alternative result: ${r.source_location}]\n${r.text.replace(/\r\n?/g, "\n")}\n[Verification basis: ${r.verification}; limitations: ${r.limitations}]`;
      const metadata = { ...location, sourceLocation: r.source_location, kind: "alternative-result", textOrigin: "agent_alternative",
        provenance: { ...r, text: undefined, tool: request.tool, submissionId: request.submission_id } };
      const oldResults = imageDomains.some(image => image.id === r.domain_id) ? map.entries.filter((entry: any) =>
        entry.kind === "alternative-result" && entry.provenance?.domain_id === r.domain_id && entry.sourceLocation === r.source_location) : [];
      if (oldResults.length > 1) reject("Image occurrence has ambiguous published readings; preserve them and resolve its mapping before updating.");
      const old = oldResults[0];
      let start: number;
      if (old) {
        const lines = canonical.split("\n");
        if (!Number.isSafeInteger(old.parsedTextLineStart) || !Number.isSafeInteger(old.parsedTextLineEnd)
          || old.parsedTextLineStart < 1 || old.parsedTextLineEnd < old.parsedTextLineStart || old.parsedTextLineEnd > lines.length
          || lines[old.parsedTextLineStart - 1] !== `[Agent alternative result: ${r.source_location}]`) reject("Published image result mapping is invalid; preserve the existing canonical text.");
        start = old.parsedTextLineStart;
        const edit = { start, end: old.parsedTextLineEnd, count: block.split("\n").length };
        lines.splice(start - 1, edit.end - start + 1, ...block.split("\n"));
        canonical = lines.join("\n");
        map.entries = map.entries.filter((entry: any) => entry !== old).map((entry: any) => {
          if (!Number.isSafeInteger(entry.parsedTextLineStart) || !Number.isSafeInteger(entry.parsedTextLineEnd)) return entry;
          const range = remapRange([entry.parsedTextLineStart, entry.parsedTextLineEnd], edit);
          return { ...entry, parsedTextLineStart: range[0], parsedTextLineEnd: range[1] };
        });
        lineEdits.push(edit);
      } else {
        canonical = canonical.replace(/\n*$/, "") + (canonical ? "\n\n" : "");
        start = canonical.split("\n").length;
        canonical += block + "\n";
      }
      map.entries.push({ ...metadata, parsedTextLineStart: start, parsedTextLineEnd: start + block.split("\n").length - 1 });
      map.entries.sort((a: any, b: any) => (a.parsedTextLineStart ?? 0) - (b.parsedTextLineStart ?? 0));
      if ([5, 6, 7].includes(map.schemaVersion)) map.alternativeResults = [...(map.alternativeResults ?? []), { block, metadata }];
    }
    for (const d of request.domains) {
      const old = previous?.domains?.find((x: any) => x.id === d.id);
      if (d.status === "reviewed" && d.presence === "present" && old?.status !== "reviewed"
        && !request.results.some((r: any) => r.domain_id === d.id)
        && !d.canonicalRanges?.length) reject("A reviewed present domain needs published result text or checked canonical ranges.");
      if (d.canonicalRanges !== undefined) {
        const count = lineEdits.length ? initialCanonicalLineCount : canonical ? canonical.replace(/\n$/, "").split("\n").length : 0;
        if (!Array.isArray(d.canonicalRanges) || !d.canonicalRanges.length || d.canonicalRanges.length > 100
          || d.canonicalRanges.some((r: any) => !Array.isArray(r) || r.length !== 2 || !Number.isSafeInteger(r[0]) || !Number.isSafeInteger(r[1]) || r[0] < 1 || r[1] < r[0] || r[1] > count)) reject("Invalid checked canonical ranges.");
      }
    }
    const c = { schemaVersion: 1, adapter: coverageAdapter(record.format), sourceSha256: actual.sourceSha256,
      canonicalTextSha256: actual.canonicalTextSha256 || request.results.length ? sha(canonical) : null, locationMapSha256: p.locationMapSha256 ?? null,
      scope: request.scope, tool: request.tool, domains: request.domains.map((d: any) => ({
        ...previous?.domains?.find((old: any) => old.id === d.id), ...d,
        ...(imageDomains.some(image => image.id === d.id) ? { visualKind: "linked-image", completionRequired: true,
          references: imageDomains.find(image => image.id === d.id)!.references ?? [] } : {}),
        decisionTool: request.tool, decisionSubmission: request.submission_id,
      })) };
    for (const domain of c.domains) if (Array.isArray(domain.canonicalRanges)) {
      domain.canonicalRanges = domain.canonicalRanges.map((range: number[]) => lineEdits.reduce(remapRange, range));
    }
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
      if (newlyResolvedImages.length && !(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        || bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || /^(%PDF-|GIF8[79]a|BM|II\*\x00|MM\x00\*)/.test(bytes.subarray(0, 8).toString("latin1"))
        || bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"
        || /^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(bytes.subarray(0, 4096).toString("utf8")))) reject("Retained image-review evidence must be an image or PDF page rendering, not extracted labels or plain text.");
      const target = path.join(directory, `derivative.${randomUUID()}`);
      await fs.writeFile(target, bytes, { flag: "wx" });
      derivative = { path: relative(root, target), sha256: d.sha256, sourceSha256: actual.sourceSha256,
        submissionId: request.submission_id, tool: request.tool, ...(newlyResolvedImages.length ? { imageDomainIds: newlyResolvedImages } : {}) };
    }
    let canonicalPath = p.parsedTextPath, mapPath = p.locationMapPath;
    const evidenceRecord = { ...record, lastProcessed: { ...p, derivatives: [...(p.derivatives ?? []), ...(derivative ? [derivative] : [])] } };
    for (const image of imageDomains) if (["reviewed", "not_material"].includes(request.domains.find((d: any) => d.id === image.id)?.status)) {
      try { await validateLinkedImageEvidence(root, evidenceRecord, image.id); }
      catch { reject("Restore the retained image-review evidence or publish a fresh image review; valid canonical text is preserved."); }
    }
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
      coverage: c, coverageSubmissions: { ...p.coverageSubmissions },
      ...(derivative ? { derivatives: [...(p.derivatives ?? []), derivative] } : {}),
      characterCount: canonical.length, lineCount: canonical ? canonical.replace(/\n$/, "").split("\n").length : 0, estimatedTokenCount: Math.ceil(canonical.length / 4) };
    if (([5, 6, 7].includes(map.schemaVersion) || validPdfPageInventory(map.pdfInventory, actual.sourceSha256)) && p.visualCoverage) record.lastProcessed.visualCoverage = {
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
    await synchronizePublishedSourceState(root, source, record);
    record.lastProcessed.coverageSubmissions[request.submission_id] = { requestSha, version: await currentSourceVersion(root, source, record) };
    const refreshError = await saveSourceRegistry(root, registry);
    return { source, version: await currentSourceVersion(root, source, record), locationMapSha256: c.locationMapSha256,
      coverageComplete: sourceCoverageComplete(record, source), verification: "agent_reported_not_mechanically_proven", ...(refreshError ? { refreshError } : {}) };
  });
}
