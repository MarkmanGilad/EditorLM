import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { posix } from "node:path";
import { safeProjectFile } from "../sources/sourceRegistry.js";
import type { ViewerSnapshot } from "./viewerContract.js";
import { maxGroupSize, maxPageItems, physicalPage, Projection, type Unit } from "./viewerMapping.js";

export type ScanWord = { text: string; points: number[] };
export type ScanLayer = { projection: Projection; words: ScanWord[]; pending: boolean };

async function artifact(root: string, file: string, hash?: string) {
  const fd = await open(await safeProjectFile(root, file), "r");
  try {
    const size = (await fd.stat()).size;
    if (size <= 0 || size > 16 * 1024 * 1024) return;
    const bytes = await fd.readFile();
    if (bytes.length !== size || (hash && createHash("sha256").update(bytes).digest("hex") !== hash)) return;
    return JSON.parse(bytes.toString("utf8"));
  } finally {
    await fd.close();
  }
}

const positive = (v: number) => Number.isFinite(v) && v > 0;
function polygon(xs: unknown, width: number, height: number): number[] | undefined {
  if (!Array.isArray(xs) || xs.length !== 8 || xs.some(p => !Number.isFinite(p))) return;
  const points = xs.map((p, i) => p / (i % 2 ? height : width));
  if (points.some(p => p < 0 || p > 1)) return;
  // Consistent winding, four real corners. A collapsed or crossing box is unusable.
  const corners = [0, 2, 4, 6].map(i => {
    const j = (i + 2) % 8, k = (j + 2) % 8;
    return (points[j] - points[i]) * (points[k + 1] - points[j + 1]) -
      (points[j + 1] - points[i + 1]) * (points[k] - points[j]);
  });
  if (!corners.every(n => n > 1e-10) && !corners.every(n => n < -1e-10)) return;
  return points;
}

/** The raw page is the original input to recognition. The prepared review PNG may
 * have been rotated later. The viewer transforms these unrotated coordinates using
 * the PDF's original viewport; applying rotationApplied here would rotate twice. */
export function projectWords(unit: Unit, raw: any, width: number, height: number): ScanLayer | undefined {
  if (!positive(width) || !positive(height) || !positive(raw?.width) || !positive(raw?.height)
    || !["inch", "pixel"].includes(raw.unit) || Math.abs(raw.width / raw.height / (width / height) - 1) >= 0.02
    || !Array.isArray(raw.words) || !raw.words.length || raw.words.length > maxPageItems) return;
  if (raw.unit === "inch" && (Math.abs(raw.width * 72 / width - 1) >= 0.02 || Math.abs(raw.height * 72 / height - 1) >= 0.02)) return;
  const words: ScanWord[] = [];
  const boundaries = new Set<number>();
  const polygons = new Set<string>();
  let text = "";
  for (const word of raw.words) {
    if (typeof word?.content !== "string" || !word.content.trim() || word.content.trim() !== word.content) return;
    const points = polygon(word.polygon, raw.width, raw.height);
    if (!points || polygons.has(points.join(","))) return;
    polygons.add(points.join(","));
    if (text) text += " ";
    boundaries.add(text.length);
    text += word.content;
    if (text.length > maxGroupSize) return;
    boundaries.add(text.length);
    words.push({ text: word.content, points });
  }
  const projection = Projection.create(unit, { key: "scan", text }, boundaries);
  if (!projection) return;
  return { projection, words, pending: unit.entry.kind === "ocr-unreviewed" || unit.entry.visualReviewStatus === "pending" };
}

/** Only retained results already attached to this source version. No scan, OCR call or write. */
export async function retainedWords(snapshot: ViewerSnapshot, unit: Unit, width: number, height: number): Promise<ScanLayer | undefined> {
  const page = physicalPage(unit);
  if (!page || !unit.entry.kind.startsWith("ocr-") || unit.entry.ocrProvider !== "azure-document-intelligence") return;
  const { record, version } = snapshot.canonical;
  const processed = record.lastProcessed;
  const file = processed?.ocrManifestPath;
  const rawFile = unit.entry.ocrRawResultPath;
  if (typeof file !== "string" || typeof rawFile !== "string" ||
    !/^\.editorlm\/processed\/[^/]+\/ocr\/(?:[^/]+\/)*manifest\.json$/.test(file)
    || !/^\.editorlm\/processed\/[^/]+\/ocr\/(?:[^/]+\/)*raw\/page-\d+\.azure\.json$/.test(rawFile)
    || rawFile.split("/ocr/")[0] !== file.split("/ocr/")[0]
    || posix.basename(rawFile) !== "page-" + String(page).padStart(4, "0") + ".azure.json") return;
  try {
    const manifest = await artifact(snapshot.root, file);
    const binding = manifest?.sourceBinding;
    const published = manifest?.publishedArtifacts;
    if (!binding || !version.sourceId || !version.versionId || binding.sourceId !== version.sourceId
      || binding.versionId !== version.versionId || binding.sourceSha256 !== version.sourceSha256
      || manifest.sourcePath !== snapshot.source || manifest.sourceFingerprint !== version.sourceSha256
      || (published && (published.canonicalTextSha256 !== version.canonicalTextSha256
        || published.locationMapSha256 !== processed.locationMapSha256))
      || !Array.isArray(manifest.pages)) return;
    const pages = manifest.pages.filter((p: any) => p?.page === page);
    if (pages.length !== 1) return;
    const p = pages[0], digest = p.artifactHashes?.rawAzurePath;
    if (p.mode !== "ocr" || p.provider !== "azure-document-intelligence" || p.rawAzurePath !== rawFile
      || ![0, 90, 180, 270].includes(p.rotationApplied ?? 0) || !/^[0-9a-f]{64}$/.test(digest)) return;
    // Azure pageNumber is batch-local. The manifest supplies the physical PDF page.
    return projectWords(unit, await artifact(snapshot.root, rawFile, digest), width, height);
  } catch {
    return; // Missing or invalid evidence: offer canonical text, never approximate coordinates.
  }
}
