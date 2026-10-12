import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { safeProjectFile, type RegistryRecord, type SourceVersion } from "./sourceRegistry.js";

const base = ".editorlm/derived/source-pages/";
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const wordPageLimitation = "Page numbers identify the retained LibreOffice view of this Word source, not printed page labels or guaranteed Microsoft Word pagination. Text matching does not certify visual fidelity.";

export interface DocxPageView {
  schemaVersion: 1; kind: "docx-page-view";
  sourceSha256: string; canonicalTextSha256: string; locationMapSha256: string;
  pdfPath: string; pdfSha256: string; pageCount: number; pageBasis: "retained_writer_render";
  locations: Array<{ sourceLocation: string; lineStart: number; lineEnd: number; status: "matched" | "unresolved";
    pageStart?: number; pageEnd?: number; basis?: string; reason?: string }>;
  renderId: string;
}

export async function loadDocxPageView(root: string, renderId: string, version: SourceVersion, record: RegistryRecord): Promise<DocxPageView> {
  if (!digest(renderId)) throw new Error("Invalid Word page view identity.");
  const bytes = await fs.readFile(await safeProjectFile(root, `${base}${renderId}.json`));
  if (sha(bytes) !== renderId) throw new Error("The retained Word page map changed.");
  const view = JSON.parse(bytes.toString("utf8"));
  if (view.schemaVersion !== 1 || view.kind !== "docx-page-view" || view.pageBasis !== "retained_writer_render"
      || view.sourceSha256 !== version.sourceSha256 || view.canonicalTextSha256 !== version.canonicalTextSha256
      || view.locationMapSha256 !== record.lastProcessed?.locationMapSha256 || !digest(view.pdfSha256)
      || view.pdfPath !== `${base}${view.pdfSha256}.pdf` || !Number.isSafeInteger(view.pageCount) || view.pageCount < 1
      || !Array.isArray(view.locations)) throw new Error("The retained Word page view does not match the current source publication.");
  for (const item of view.locations) {
    if (typeof item.sourceLocation !== "string" || !Number.isSafeInteger(item.lineStart) || !Number.isSafeInteger(item.lineEnd)
        || item.lineStart < 1 || item.lineEnd < item.lineStart || !["matched", "unresolved"].includes(item.status)
        || item.status === "matched" && (item.basis !== "complete_normalized_text_match" || !Number.isSafeInteger(item.pageStart)
          || !Number.isSafeInteger(item.pageEnd) || item.pageStart < 1 || item.pageEnd < item.pageStart || item.pageEnd > view.pageCount)) {
      throw new Error("Invalid Word page mapping.");
    }
  }
  if (sha(await fs.readFile(await safeProjectFile(root, view.pdfPath))) !== view.pdfSha256) throw new Error("The retained Word PDF changed.");
  return { ...view, renderId };
}

export async function currentDocxPageView(root: string, version: SourceVersion, record: RegistryRecord): Promise<DocxPageView | undefined> {
  if (!version.sourceSha256 || !version.canonicalTextSha256 || !record.lastProcessed?.locationMapSha256) return undefined;
  const key = sha([version.sourceSha256, version.canonicalTextSha256, record.lastProcessed.locationMapSha256].join("\n"));
  let bytes: Buffer;
  try { bytes = await fs.readFile(await safeProjectFile(root, `${base}current-${key}.json`)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  return loadDocxPageView(root, JSON.parse(bytes.toString("utf8")).renderId, version, record);
}
