import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { safeProjectFile } from "./sourceRegistry.js";
import { OcrGatewayError, azureOcrLocales, type OcrGateway } from "../gateway/ocrGatewayClient.js";
import type { SourceProcessingRequest } from "./sourceProcessingRequests.js";

let gateway: OcrGateway | undefined;
export function configureAzureOcr(value: OcrGateway | undefined): void { gateway = value; }
export class SourceProcessingDeferred extends Error {
  readonly code = "azure_ocr_pending";
  constructor(readonly retryAt: number) { super("Azure OCR is waiting; the saved request will resume."); }
}
type Batch = { index: number; pages: number[]; payload: string; result: string; sha256: string; bytes: number; contentType: string };
type Journal = { id: string; phase: "submitting" | "running" | "saved" | "acknowledged"; resultSha256?: string; failures: number; retryAt: number };
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

async function atomicWrite(target: string, content: string): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  const file = await fs.open(temporary, "wx", 0o600);
  try { await file.writeFile(content, "utf8"); await file.sync(); }
  finally { await file.close(); }
  try {
    await fs.rename(temporary, target);
    // Cloud workspaces use Linux persistent disks. Persist the directory entry
    // before acknowledging delivery; do not fall back to a non-atomic copy.
    if (process.platform !== "win32") {
      const directory = await fs.open(path.dirname(target), "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

function validatePages(pages: unknown, count: number): void {
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!Array.isArray(pages) || pages.length !== count) throw new OcrGatewayError("azure_ocr_result_invalid");
  for (const [i, p] of pages.entries()) {
    if (!p || p.pageNumber !== i+1 || !finite(p.width) || !finite(p.height) || p.width <= 0 || p.height <= 0
      || !["inch","pixel"].includes(p.unit) || !finite(p.angle ?? 0)
      || !Array.isArray(p.lines ?? []) || (p.lines?.length ?? 0) > 20000
      || !Array.isArray(p.words ?? []) || (p.words?.length ?? 0) > 200000) throw new OcrGatewayError("azure_ocr_result_invalid");
    for (const line of p.lines ?? []) {
      if (!line || typeof line.content !== "string" || !Array.isArray(line.polygon) || line.polygon.length !== 8
        || line.polygon.some((v: unknown) => !finite(v) || Math.abs(v) > Math.max(p.width,p.height)*2)) throw new OcrGatewayError("azure_ocr_result_invalid");
    }
    for (const w of p.words ?? []) {
      if (!w || typeof w.content !== "string" || !finite(w.confidence) || w.confidence < 0 || w.confidence > 1) throw new OcrGatewayError("azure_ocr_result_invalid");
      if (w.polygon !== undefined && (!Array.isArray(w.polygon) || w.polygon.length !== 8
        || w.polygon.some((v: unknown) => !finite(v) || Math.abs(v) > Math.max(p.width,p.height)*2))) throw new OcrGatewayError("azure_ocr_result_invalid");
    }
  }
}

export function ocrRequestDirectory(root: string, request: SourceProcessingRequest): string {
  if (!/^[a-f0-9-]{36}$/.test(request.id)) throw new Error("azure_ocr_request_invalid");
  return path.join(root, ".editorlm", "ocr-jobs", request.id);
}

/** One bounded step per wake. Provider jobs persist across extension lifetimes. */
export async function advanceAzureOcr(root: string, request: SourceProcessingRequest, signal: AbortSignal,
  service: OcrGateway | undefined = gateway): Promise<void> {
  if (!service) throw new OcrGatewayError("azure_ocr_unavailable");
  const prefix = `.editorlm/ocr-jobs/${request.id}/`;
  ocrRequestDirectory(root, request);
  const output = async (name: string): Promise<string> => {
    // safeProjectFile intentionally requires an existing file. New journal and
    // result files instead use the already validated descriptor's directory.
    const descriptorPath = await safeProjectFile(root, prefix + "request.json");
    const target = path.join(path.dirname(descriptorPath), name);
    try { return await safeProjectFile(root, prefix + name); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return target; throw error; }
  };
  const read = async (name: string) => JSON.parse(await fs.readFile(await safeProjectFile(root, prefix + name), "utf8"));
  const descriptor = await read("request.json");
  const locale = descriptor.languageSelection?.locale ?? undefined;
  if (locale !== undefined && !(azureOcrLocales as readonly string[]).includes(locale)) throw new OcrGatewayError("azure_ocr_language_unsupported");
  if (descriptor.languageSelection && JSON.stringify(descriptor.languageSelection.selectedCodes) !== JSON.stringify([...request.languages].sort())) throw new OcrGatewayError("azure_ocr_request_invalid");
  if (["sourceId", "versionId", "sourceSha256"].some(k => descriptor.binding?.[k] !== request[k as keyof SourceProcessingRequest])
    || !Array.isArray(descriptor.batches) || descriptor.batches.length > 10000) throw new OcrGatewayError("azure_ocr_request_invalid");
  const seen = new Set<number>();
  for (let index = 0; index < descriptor.batches.length; index++) {
    const b = descriptor.batches[index] as Batch;
    const stem = `batch-${String(index).padStart(4, "0")}`;
    if (b.index !== index || b.payload !== `${stem}.payload` || b.result !== `${stem}.result.json`
      || !/^[a-f0-9]{64}$/.test(b.sha256) || !Array.isArray(b.pages) || b.pages.length < 1 || b.pages.length > 16
      || !Number.isSafeInteger(b.bytes) || b.bytes <= 0 || b.bytes > 32*1024*1024
      || !["application/pdf", "image/tiff"].includes(b.contentType)) throw new OcrGatewayError("azure_ocr_request_invalid");
    for (const p of b.pages) {
      if (!Number.isSafeInteger(p) || p < 1 || seen.has(p)) throw new OcrGatewayError("azure_ocr_request_invalid");
      seen.add(p);
    }
  }
  if (JSON.stringify([...seen].sort((a,b)=>a-b)) !== JSON.stringify(descriptor.pages)) throw new OcrGatewayError("azure_ocr_request_invalid");
  for (const b of descriptor.batches as Batch[]) {
    signal.throwIfAborted();
    const name = `batch-${String(b.index).padStart(4,"0")}.job.json`;
    const journalPath = await output(name);
    let job: Journal;
    try { job = await read(name); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      job = { id: randomUUID(), phase: "submitting", failures: 0, retryAt: 0 };
      await atomicWrite(journalPath, JSON.stringify(job));
    }
    if (!/^[a-f0-9-]{36}$/.test(job.id) || !["submitting", "running", "saved", "acknowledged"].includes(job.phase)
      || !Number.isSafeInteger(job.failures) || !Number.isFinite(job.retryAt)) throw new OcrGatewayError("azure_ocr_request_invalid");
    if (job.retryAt > Date.now()) throw new SourceProcessingDeferred(job.retryAt);
    if (job.phase === "acknowledged") {
      const result = await fs.readFile(await safeProjectFile(root, prefix+b.result), "utf8");
      if (sha(result) !== job.resultSha256) throw new OcrGatewayError("azure_ocr_result_invalid");
      continue;
    }
    try {
      if (job.phase !== "saved") {
        const payload = await safeProjectFile(root, prefix+b.payload);
        if ((await fs.stat(payload)).size !== b.bytes) throw new OcrGatewayError("azure_ocr_request_invalid");
        const data = await fs.readFile(payload);
        if (data.length !== b.bytes || sha(data) !== b.sha256) throw new OcrGatewayError("azure_ocr_request_invalid");
        const response = job.phase === "submitting"
          ? await service.submit(job.id, data, b.sha256, b.pages.length, b.contentType, signal, locale)
          : await service.poll(job.id, signal);
        job.phase = "running";
        job.failures = 0;
        if (response.status !== "succeeded") {
          if (response.status !== "running") throw new OcrGatewayError("azure_ocr_result_invalid");
          job.retryAt = Date.now()+5000;
          await atomicWrite(journalPath, JSON.stringify(job));
          throw new SourceProcessingDeferred(job.retryAt);
        }
        const raw = response.resultJson!;
        if (sha(raw) !== response.resultSha256) throw new OcrGatewayError("azure_ocr_result_invalid");
        const parsed = JSON.parse(raw), result = parsed.analyzeResult;
        if (parsed.status !== "succeeded" || result?.modelId !== "prebuilt-read" || result?.apiVersion !== "2024-11-30"
          || !Array.isArray(result.pages) || result.pages.length !== b.pages.length
          || result.pages.some((p: { pageNumber: number }, i: number) => p.pageNumber !== i+1)) throw new OcrGatewayError("azure_ocr_result_invalid");
        validatePages(result.pages, b.pages.length);
        await atomicWrite(await output(b.result), raw);
        job.phase = "saved"; job.resultSha256 = response.resultSha256; job.retryAt = 0;
        await atomicWrite(journalPath, JSON.stringify(job));
      }
      // Result survives a failed ACK; retries cannot repeat the provider POST.
      const saved = await fs.readFile(await safeProjectFile(root,prefix+b.result), "utf8");
      if (sha(saved) !== job.resultSha256) throw new OcrGatewayError("azure_ocr_result_invalid");
      const ack = await service.acknowledge(job.id, job.resultSha256!, signal);
      if (ack.status !== "acknowledged") throw new OcrGatewayError("azure_ocr_response_invalid");
      job.phase = "acknowledged"; job.retryAt = 0;
      await atomicWrite(journalPath, JSON.stringify(job));
    } catch (error) {
      if (!(error instanceof OcrGatewayError) || !error.retryable) throw error;
      job.failures++;
      job.retryAt = Date.now()+Math.max(error.retryAfterMs,Math.min(300_000,5000*2**Math.min(job.failures,6)))+Math.floor(Math.random()*1000);
      await atomicWrite(journalPath, JSON.stringify(job));
      if (job.failures >= 8) throw new OcrGatewayError("azure_ocr_retry_exhausted");
      throw new SourceProcessingDeferred(job.retryAt);
    }
  }
}
