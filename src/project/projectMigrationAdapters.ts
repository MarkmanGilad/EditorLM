import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { advanceSourceVersion, createSourceLifecycle, fingerprintCanonicalLocations, sourceRevision, validSourceApproval, validSourceLifecycle, type SourceLifecycle } from "../shared/sourceState.js";
import { readSourceRegistry, registryRelative, type SourceRegistry } from "../sources/sourceRegistry.js";
import { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { migrationPath, atomicMigrationWrite } from "./projectMigrationTransaction.js";
import { object } from "./projectMigrationInspection.js";
import type { MigrationHold } from "./projectMigrationGate.js";
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** Read the installed product's Python declaration without executing its runtime. */
export function reusableOcrVersions(script: string): { current: number; reusable: Set<number> } {
  const current = Number(script.match(/^PROCESSOR_VERSION\s*=\s*(\d+)\s*$/m)?.[1]);
  const declaration = script.match(/^REUSABLE_OCR_PROCESSOR_VERSIONS\s*=\s*\{([^}]+)\}/m)?.[1];
  if (!Number.isSafeInteger(current) || current < 1 || !declaration) throw new Error("Unknown OCR version declaration.");
  const versions = declaration.split(",").map(token => token.trim()).filter(Boolean);
  if (versions.some(token => token !== "PROCESSOR_VERSION" && !/^\d+$/.test(token))) throw new Error("Unknown reusable OCR version declaration.");
  return { current, reusable: new Set(versions.map(token => token === "PROCESSOR_VERSION" ? current : Number(token))) };
}

/** Historical format adapters are deliberately isolated from ordinary readers. */
export async function adaptMigrationRegistry(root: string, stage: string, operationId: string): Promise<{ registry: SourceRegistry; warnings: string[] }> {
  const ocrVersions = reusableOcrVersions(await fs.readFile(path.join(__dirname, "../../../resources/project-shell/tools/ocr-source.py"), "utf8"));
  const original = JSON.parse(await fs.readFile(path.join(root, registryRelative), "utf8"));
  if (!object(original) || !object(original.sources) || ![1, 2].includes(original.schemaVersion)) throw new Error("Unsupported migration registry.");
  const registry: any = structuredClone(original), warnings: string[] = [];
  if (original.schemaVersion === 1) {
    // Schema 1 records were keyed by the original path and had no lifecycle.
    if (original.deletedSources || original.approvals || original.unresolvedIdentities) throw new Error("Unknown schema-1 extension; preserve it for review.");
    Object.assign(registry, { schemaVersion: 2, deletedSources: {}, approvals: {}, unresolvedIdentities: {} });
  }
  const all = [...Object.entries(registry.sources), ...Object.values(registry.deletedSources ?? {}).map((item: any) => [item.lastPath, item.record])];
  for (const [source, raw] of all) {
    const record = raw as any;
    migrationPath(root, source);
    if (!object(raw) || !hash(record.sourceSha256)) throw new Error(`Unsupported source identity: ${source}`);
    if (original.schemaVersion === 1) {
      const id = `source-${sha(`${operationId}\0${source}`).slice(0, 32)}`;
      Object.assign(record, createSourceLifecycle(hash(record.lastProcessed?.sourceSha256) ? record.lastProcessed.sourceSha256 : record.sourceSha256, id));
      const processed = record.lastProcessed;
      if (hash(processed?.canonicalTextSha256)) {
        const version = record.versions.v1;
        Object.assign(version, { canonicalRevision: 1, canonicalTextSha256: processed.canonicalTextSha256,
          parsedTextPath: processed.parsedTextPath ?? source, locationMapPath: processed.locationMapPath,
          locationMapSha256: processed.locationMapSha256 ?? null });
        if (processed.locationMapPath) {
          try { const map = JSON.parse(await fs.readFile(migrationPath(root, processed.locationMapPath), "utf8"));
            if (Array.isArray(map.entries)) version.locationsSha256 = fingerprintCanonicalLocations(map.entries);
          } catch { /* Ordinary reprocessing or a correction hold is chosen below. */ }
        }
        Object.assign(processed, sourceRevision(record as SourceLifecycle));
      }
      if (record.navigation?.version && record.navigation.version.sourceSha256 === record.versions.v1.sourceSha256) {
        Object.assign(record.navigation.version, sourceRevision(record as SourceLifecycle));
      }
      advanceSourceVersion(record as SourceLifecycle, record.sourceSha256);
    }
    for (const version of Object.values(record.versions ?? {}) as any[]) if (object(version.domains)) delete version.domains.summary;
    if (record.maintenance?.approvalRefs) delete record.maintenance.approvalRefs.summary;
    delete record.summaryDirectory;
    if (record.navigation) for (const key of ["summaryKind", "generalSummaryPath", "contextSummaries", "context", "summaryHashes", "summaryRequirement", "retiredSummaries"]) delete record.navigation[key];
    if (!validSourceLifecycle(raw)) throw new Error(`Unknown source lifecycle: ${source}`);
    const artifacts: string[] = [];
    let unsafe = false, unsupportedOcr = false;
    const p = record.lastProcessed;
    const expectedDecisions = Math.max(p?.ocrRecordedDecisionCount ?? 0, (p?.ocrRequiredReviewCount ?? 0) - (p?.ocrReviewPendingCount ?? 0), 0);
    let manifestPath = p?.ocrManifestPath;
    if (!manifestPath && p?.locationMapPath) {
      try { manifestPath = JSON.parse(await fs.readFile(migrationPath(root, p.locationMapPath), "utf8")).ocrManifestPath; } catch { /* Readiness checks cover the map. */ }
    }
    if (!manifestPath && record.ocrPending?.reviewQueuePath) manifestPath = path.posix.join(path.posix.dirname(record.ocrPending.reviewQueuePath), "manifest.json");
    if (manifestPath && original.schemaVersion === 1) {
      try { await adaptLegacyOcrBinding(root, stage, source, manifestPath, record, ocrVersions.current); }
      catch { /* Unprovable saved decisions are held below; originals remain intact. */ }
    }
    const metadata = async (relative: string) => {
      try { return await fs.readFile(migrationPath(stage, relative), "utf8"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return fs.readFile(migrationPath(root, relative), "utf8"); }
    };
    if (manifestPath) {
      const corrections = path.posix.join(path.posix.dirname(manifestPath), "corrections.jsonl");
      let content = "";
      try { content = await metadata(corrections); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") { unsafe = true; artifacts.push(corrections); } }
      if (expectedDecisions > 0) {
        try {
          const ids = new Set(content.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line).itemId));
          if (ids.size < expectedDecisions) { unsafe = true; artifacts.push(corrections); }
        } catch { unsafe = true; artifacts.push(corrections); }
      }
      if (content.trim()) {
        artifacts.push(corrections);
        try {
          const manifest = JSON.parse(await metadata(manifestPath));
          for (const line of content.split(/\r?\n/).filter(line => line.trim())) {
            const decision = JSON.parse(line), binding = decision.sourceBinding;
            const version = binding && record.versions[binding.versionId];
            if (!binding || binding.sourceId !== record.sourceId || !version || binding.sourceSha256 !== version.sourceSha256
              || manifest.sourcePath !== source || manifest.sourceBinding?.sourceId !== binding.sourceId || manifest.sourceBinding?.versionId !== binding.versionId
              || manifest.sourceFingerprint !== binding.sourceSha256 || !manifest.pages?.some((page: any) => `page-${String(page.page).padStart(4, "0")}` === decision.itemId)) unsafe = true;
          }
        } catch { unsafe = true; }
      }
      try {
        const manifest = JSON.parse(await metadata(manifestPath));
        if (!ocrVersions.reusable.has(manifest.processorVersion)) {
          unsupportedOcr = true;
          warnings.push(`${source}: OCR version cannot be reused; ordinary reprocessing is required.`);
          record.relocationRecovery = { ...record.relocationRecovery, canonical: true };
          record.versions[record.currentVersion].domains.extraction = { status: "pending", note: "OCR format requires local reprocessing." };
        }
      } catch { warnings.push(`${source}: OCR manifest needs local reprocessing.`); }
    }
    if (!manifestPath && expectedDecisions > 0) { unsafe = true; artifacts.push(p?.parsedTextPath ?? source); }
    const manualTexts = [p?.kind === "direct-text-corrected" ? p : undefined, record.supersededCorrection].filter(Boolean);
    for (const manual of manualTexts) {
      const corrected = manual.parsedTextPath;
      if (typeof corrected === "string") artifacts.push(corrected);
      try {
        if (!corrected || !hash(manual.sourceSha256) || !Object.values(record.versions).some((version: any) => version.sourceSha256 === manual.sourceSha256)
          || sha(await fs.readFile(migrationPath(root, corrected))) !== manual.canonicalTextSha256) unsafe = true;
      } catch { unsafe = true; }
    }
    if (unsafe) {
      record.migrationHold = { operationId, sourceId: record.sourceId, versionId: record.currentVersion,
        reason: "Saved corrections or review decisions cannot be bound safely to this source and page.", artifacts,
        nextAction: "Preserve the saved correction bindings for recovery, or use EditorLM: Reprocess Held Source to explicitly reprocess while retaining earlier evidence." } satisfies MigrationHold;
      warnings.push(`${source}: saved corrections need a binding decision.`);
    } else if (registry.sources[source]) {
      if (unsupportedOcr) {
        record.migrationRetainedProcessing = { previous: record.migrationRetainedProcessing, operationId, lastProcessed: record.lastProcessed, ocrPending: record.ocrPending, extractionRequest: record.extractionRequest };
        delete record.lastProcessed; delete record.ocrPending; delete record.extractionRequest;
        warnings.push(`${source}: prior OCR decisions remain in the saved generation; new OCR pages require normal review.`);
      }
      try {
        await inspectCanonicalTextReadiness(root, source, record);
        record.versions[record.currentVersion].domains.extraction = { status: "finished", note: "Retained canonical text validated during upgrade." };
      } catch {
        delete record.extractionRequest;
        if (p) record.relocationRecovery = { ...record.relocationRecovery, canonical: true };
        record.versions[record.currentVersion].domains.extraction = { status: "pending", note: "Ordinary local reprocessing required." };
        warnings.push(`${source}: ordinary registration or local reprocessing is required.`);
      }
    }
  }
  for (const [id, approval] of Object.entries(registry.approvals) as [string, any][]) {
    if (!Array.isArray(approval.domains)) throw new Error("Unknown approval format.");
    approval.domains = approval.domains.filter((domain: string) => domain !== "summary");
    if (!approval.domains.length) { delete registry.approvals[id]; continue; }
    if (!validSourceApproval(approval)) throw new Error("Invalid retained approval.");
  }
  for (const [, record] of all as [string, any][]) for (const [domain, ids] of Object.entries(record.maintenance.approvalRefs)) {
    record.maintenance.approvalRefs[domain] = (ids as string[]).filter(id => registry.approvals[id]);
  }
  await atomicMigrationWrite(path.join(stage, registryRelative), JSON.stringify(registry, null, 2) + "\n");
  await readSourceRegistry(stage);
  return { registry, warnings };
}

/** Only the historical schema-1 path/hash/page contract can establish a new lifecycle binding. */
async function adaptLegacyOcrBinding(root: string, stage: string, source: string, manifestPath: string, record: any, currentProcessorVersion: number): Promise<void> {
  const manifest = JSON.parse(await fs.readFile(migrationPath(root, manifestPath), "utf8"));
  if (manifest.sourceBinding || manifest.sourcePath !== source || !Array.isArray(manifest.pages) || !Number.isInteger(manifest.processorVersion) || manifest.processorVersion < 1 || manifest.processorVersion > currentProcessorVersion) return;
  const versions = Object.entries(record.versions).filter(([, version]: [string, any]) => version.sourceSha256 === manifest.sourceFingerprint);
  if (versions.length !== 1) return;
  const [versionId] = versions[0]!;
  const binding = { sourceId: record.sourceId, versionId, sourceSha256: manifest.sourceFingerprint };
  const pages = new Map<string, any>();
  for (const page of manifest.pages) {
    if (!Number.isSafeInteger(page.page) || page.page < 1 || !["ocr", "agent-vision", "selectable"].includes(page.mode)) return;
    const id = `page-${String(page.page).padStart(4, "0")}`;
    if (pages.has(id)) return;
    pages.set(id, page);
  }
  const directory = path.posix.dirname(manifestPath), queuePath = `${directory}/review-queue.json`, correctionsPath = `${directory}/corrections.jsonl`;
  const queue = JSON.parse(await fs.readFile(migrationPath(root, queuePath), "utf8"));
  if (queue.sourceBinding || queue.sourcePath !== source || !Array.isArray(queue.items)
    || queue.items.some((item: any) => pages.get(item.id)?.page !== item.page)) return;
  const lines = await fs.readFile(migrationPath(root, correctionsPath), "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
  const replacements = new Map<string, string>();
  const rewritten: string[] = [];
  for (const line of lines.split(/\r?\n/).filter(line => line.trim())) {
    const item = JSON.parse(line), page = pages.get(item.itemId);
    if (item.sourceBinding || !page || page.mode === "selectable" || !["confirmed", "corrected", "unresolved"].includes(item.status)) return;
    if (item.status === "corrected" && !(typeof item.reviewedText === "string" && item.reviewedText.trim())
      || item.status === "unresolved" && !(typeof item.note === "string" && item.note.trim())) return;
    if (item.supersedes !== undefined) {
      const replaced = replacements.get(item.supersedes); if (!replaced) return; item.supersedes = replaced;
    }
    item.sourceBinding = binding;
    const next = JSON.stringify(item); replacements.set(sha(line), sha(next)); rewritten.push(next);
  }
  manifest.sourceBinding = binding; queue.sourceBinding = binding;
  await atomicMigrationWrite(migrationPath(stage, manifestPath), JSON.stringify(manifest, null, 2) + "\n");
  await atomicMigrationWrite(migrationPath(stage, queuePath), JSON.stringify(queue, null, 2) + "\n");
  if (lines.trim()) await atomicMigrationWrite(migrationPath(stage, correctionsPath), rewritten.join("\n") + "\n");
}
