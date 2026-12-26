import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { safeProjectFile } from "./sourceRegistry.js";
import { OcrGatewayError, azureOcrLocales, type OcrGateway, type OcrReply } from "../gateway/ocrGatewayClient.js";
import type { SourceProcessingRequest } from "./sourceProcessingRequests.js";
import { automaticCloudWork } from "../gateway/automaticCloudWork.js";
import { atomicReplace } from "../shared/atomicReplace.js";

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
  // A temporary Windows sharing violation must retry only the same rename,
  // never the recognition request. Keep the directory sync on POSIX.
  await atomicReplace(target, content);
  if (process.platform !== "win32") {
    const directory = await fs.open(path.dirname(target), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }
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

function checkedResult(reply: OcrReply, batch: Batch, expected?: string): string {
  const raw = reply.resultJson;
  if (reply.status !== "succeeded" || typeof raw !== "string" || sha(raw) !== reply.resultSha256
    || (expected !== undefined && reply.resultSha256 !== expected)) throw new OcrGatewayError("azure_ocr_result_invalid");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new OcrGatewayError("azure_ocr_result_invalid"); }
  const result = parsed?.analyzeResult;
  if (parsed?.status !== "succeeded" || result?.modelId !== "prebuilt-read" || result?.apiVersion !== "2024-11-30")
    throw new OcrGatewayError("azure_ocr_result_invalid");
  validatePages(result.pages, batch.pages.length);
  return raw;
}

export function ocrRequestDirectory(root: string, request: SourceProcessingRequest): string {
  if (!/^[a-f0-9-]{36}$/.test(request.id)) throw new Error("azure_ocr_request_invalid");
  return path.join(root, ".editorlm", "ocr-jobs", request.id);
}

/** One bounded step per wake. Provider jobs persist across extension lifetimes. */
export async function advanceAzureOcr(root: string, request: SourceProcessingRequest, signal: AbortSignal,
  service: OcrGateway | undefined = gateway, canSubmit: () => boolean = automaticCloudWork.canStart): Promise<void> {
  if (!service) throw new OcrGatewayError("azure_ocr_unavailable");
  return runAzureOcr(root, request, signal, { kind: "funded", service, canSubmit });
}

/** Recover only existing work. The supplied capability deliberately has no
 * submit method: loss of funding must never turn a restart into a new upload.
 * Source ownership and the native save/stop fence are held by the caller. */
export async function recoverAzureOcr(root: string, request: SourceProcessingRequest, signal: AbortSignal,
  service: Pick<OcrGateway, "poll" | "acknowledge"> | undefined = gateway): Promise<void> {
  if (!service) throw new OcrGatewayError("azure_ocr_unavailable");
  return runAzureOcr(root, request, signal, { kind: "recovery", service });
}

type OcrWork = { kind: "funded"; service: OcrGateway; canSubmit: () => boolean }
  | { kind: "recovery"; service: Pick<OcrGateway, "poll" | "acknowledge"> };

async function requestState(root: string, request: SourceProcessingRequest) {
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
  return { prefix, output, read, descriptor };
}

function validJournal(job: Journal): void {
  if (!job || !/^[a-f0-9-]{36}$/.test(job.id) || !["submitting", "running", "saved", "acknowledged"].includes(job.phase)
    || !Number.isSafeInteger(job.failures) || job.failures < 0 || !Number.isFinite(job.retryAt) || job.retryAt < 0
    || (["saved", "acknowledged"].includes(job.phase) && !/^[a-f0-9]{64}$/.test(job.resultSha256 ?? ""))) throw new OcrGatewayError("azure_ocr_request_invalid");
}

/** Read existing request/journal metadata only, before claiming recovery work.
 * Absence means no recovery; corrupt or foreign metadata must fail closed. */
export async function hasRecoverableAzureOcr(root: string, request: SourceProcessingRequest): Promise<boolean> {
  if (["extract", "pdf_inventory"].includes(request.processor ?? "") || request.mode === "agent_vision") return false;
  let state: Awaited<ReturnType<typeof requestState>>;
  try { state = await requestState(root, request); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  let found = false;
  for (const batch of state.descriptor.batches as Batch[]) {
    let job: Journal;
    try { job = await state.read(`batch-${String(batch.index).padStart(4,"0")}.job.json`); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    validJournal(job); found = true;
  }
  return found;
}

// Explicit retries can retain the same provider job in two request folders.
// The provider may delete a result as soon as we acknowledge it. A matching
// older copy can then be the only remaining source of these exact bytes.
async function retainedResult(root: string, request: SourceProcessingRequest, descriptor: unknown,
  batch: Batch, name: string, job: Journal, signal: AbortSignal): Promise<string | undefined> {
  const parent = path.dirname(ocrRequestDirectory(root, request));
  for await (const item of await fs.opendir(parent)) {
    signal.throwIfAborted();
    if (!item.isDirectory() || item.name === request.id || !/^[a-f0-9-]{36}$/.test(item.name)) continue;
    const read = async (file: string, limit: number) => {
      const target = await safeProjectFile(root, ".editorlm/ocr-jobs/" + item.name + "/" + file);
      if ((await fs.stat(target)).size > limit) throw new Error("Oversized OCR recovery candidate");
      return fs.readFile(target, "utf8");
    };
    try {
      const candidate: Journal = JSON.parse(await read(name, 4096));
      if (candidate.id !== job.id || candidate.resultSha256 !== job.resultSha256
        || !["saved", "acknowledged"].includes(candidate.phase)) continue;
      validJournal(candidate);
      // Require the same source/version/hash, processing signature, languages,
      // original page numbers, payload identities and batch order.
      if (!isDeepStrictEqual(JSON.parse(await read("request.json", 1024 * 1024)), descriptor)) continue;
      signal.throwIfAborted();
      const raw = await read(batch.result, 128 * 1024 * 1024);
      return checkedResult({ status: "succeeded", resultJson: raw, resultSha256: candidate.resultSha256 }, batch, job.resultSha256);
    } catch {
      signal.throwIfAborted();
      // An unrelated or incomplete historical job is never a reason to
      // replace a result, prevent remote recovery or abandon a later match.
    }
  }
  return undefined;
}

async function restoreMissing(target: string, raw: string, signal: AbortSignal): Promise<void> {
  const pending = target + "." + randomUUID() + ".restore";
  await atomicWrite(pending, raw);
  try {
    // Create the file only if the sync client hasn't restored its own copy.
    // A hard link publishes all bytes together without truncating a live file.
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try { await fs.link(pending, target); break; }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST") return;
        if (process.platform !== "win32" || attempt >= 7 || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw error;
        await pause(50, undefined, { signal });
      }
    }
    if (process.platform !== "win32") {
      const directory = await fs.open(path.dirname(target), "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally { await fs.rm(pending, { force: true }); }
}

async function runAzureOcr(root: string, request: SourceProcessingRequest, signal: AbortSignal,
  work: OcrWork): Promise<void> {
  const service = work.service;
  const { prefix, output, read, descriptor } = await requestState(root, request);
  const locale = descriptor.languageSelection?.locale ?? undefined;
  const step = async (b: Batch): Promise<void> => {
    signal.throwIfAborted();
    const name = `batch-${String(b.index).padStart(4,"0")}.job.json`;
    const journalPath = await output(name);
    let job: Journal;
    let created = false;
    try { job = await read(name); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (work.kind === "recovery" || !work.canSubmit()) throw new SourceProcessingDeferred(Date.now() + 5000);
      // A result with a missing receipt is evidence of earlier work. Creating
      // a fresh id here could bill for the source again during folder sync.
      const orphan = await safeProjectFile(root, prefix + b.result).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (orphan) throw new OcrGatewayError("azure_ocr_receipt_missing");
      created = true;
      job = { id: randomUUID(), phase: "submitting", failures: 0, retryAt: 0 };
      await atomicWrite(journalPath, JSON.stringify(job));
    }
    validJournal(job);
    if (job.retryAt > Date.now()) throw new SourceProcessingDeferred(job.retryAt);
    try {
      if (job.phase === "submitting" || job.phase === "running") {
        let response;
        if (job.phase === "submitting" && work.kind === "funded") {
          if (!work.canSubmit()) throw new SourceProcessingDeferred(Date.now() + 5000);
          let data: Buffer | undefined;
          try {
            const payload = await safeProjectFile(root, prefix + b.payload);
            if ((await fs.stat(payload)).size !== b.bytes) throw new OcrGatewayError("azure_ocr_request_invalid");
            data = await fs.readFile(payload);
            if (data.length !== b.bytes || sha(data) !== b.sha256) throw new OcrGatewayError("azure_ocr_request_invalid");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            if (created) throw new OcrGatewayError("azure_ocr_payload_missing");
          }
          signal.throwIfAborted();
          if (data) {
            if (!work.canSubmit()) throw new SourceProcessingDeferred(Date.now() + 5000);
            response = await work.service.submit(job.id, data, b.sha256, b.pages.length, b.contentType, signal, locale);
            job.phase = "running";
          } else {
            // The upload may have finished before its local payload disappeared.
            // Even a funded restart can read that job without sending new bytes.
            try { response = await service.poll(job.id, signal); }
            catch (error) {
              if (error instanceof OcrGatewayError && error.code === "azure_ocr_request_not_found") {
                throw new OcrGatewayError("azure_ocr_payload_missing");
              }
              throw error;
            }
          }
        } else {
          // A submitting journal may predate the upload, or its reply may have
          // been lost. Poll that exact id without reading/uploading the payload.
          // Keep submitting until success: the server's running reply can also
          // mean a reservation awaiting a later, funded submission.
          response = await service.poll(job.id, signal);
        }
        job.failures = 0;
        if (response.status !== "succeeded") {
          if (response.status !== "running") throw new OcrGatewayError("azure_ocr_result_invalid");
          job.retryAt = Date.now()+5000;
          await atomicWrite(journalPath, JSON.stringify(job));
          throw new SourceProcessingDeferred(job.retryAt);
        }
        const raw = checkedResult(response, b);
        signal.throwIfAborted();
        await atomicWrite(await output(b.result), raw);
        job.phase = "saved"; job.resultSha256 = response.resultSha256; job.retryAt = 0;
        await atomicWrite(journalPath, JSON.stringify(job));
      }
      // Result survives a failed ACK; retries cannot repeat the provider POST.
      const readSaved = async () => {
        const file = await safeProjectFile(root, prefix + b.result);
        if ((await fs.stat(file)).size > 128 * 1024 * 1024) throw new OcrGatewayError("azure_ocr_result_invalid");
        return fs.readFile(file, "utf8");
      };
      let saved: string;
      try { saved = await readSaved(); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        signal.throwIfAborted();
        let raw = await retainedResult(root, request, descriptor, b, name, job, signal);
        signal.throwIfAborted();
        if (raw === undefined) {
          if (job.phase === "acknowledged") throw new OcrGatewayError("azure_ocr_result_missing");
          const remote = await service.poll(job.id, signal);
          if (remote.status === "running") {
            job.retryAt = Date.now() + 5000;
            await atomicWrite(journalPath, JSON.stringify(job));
            throw new SourceProcessingDeferred(job.retryAt);
          }
          raw = checkedResult(remote, b, job.resultSha256);
        }
        signal.throwIfAborted();
        await restoreMissing(await output(b.result), raw, signal);
        saved = await readSaved();
      }
      if (sha(saved) !== job.resultSha256) throw new OcrGatewayError("azure_ocr_result_invalid");
      signal.throwIfAborted();
      if (job.phase === "acknowledged") return;
      const ack = await service.acknowledge(job.id, job.resultSha256!, signal);
      if (ack.status !== "acknowledged") throw new OcrGatewayError("azure_ocr_response_invalid");
      job.phase = "acknowledged"; job.retryAt = 0;
      await atomicWrite(journalPath, JSON.stringify(job));
    } catch (error) {
      if (work.kind === "recovery" && job.phase === "submitting"
        && error instanceof OcrGatewayError && error.code === "azure_ocr_request_not_found") {
        job.retryAt = Date.now() + 5000;
        await atomicWrite(journalPath, JSON.stringify(job));
        throw new SourceProcessingDeferred(job.retryAt);
      }
      if (!(error instanceof OcrGatewayError) || !error.retryable) throw error;
      job.failures++;
      job.retryAt = Date.now()+Math.max(error.retryAfterMs,Math.min(300_000,5000*2**Math.min(job.failures,6)))+Math.floor(Math.random()*1000);
      await atomicWrite(journalPath, JSON.stringify(job));
      if (job.failures >= 8) throw new OcrGatewayError("azure_ocr_retry_exhausted");
      throw new SourceProcessingDeferred(job.retryAt);
    }
  };
  let retryAt = Infinity;
  let failure: unknown;
  for (const b of descriptor.batches as Batch[]) {
    signal.throwIfAborted();
    try { await step(b); }
    catch (error) {
      if (work.kind !== "recovery") throw error;
      signal.throwIfAborted();
      // An unstarted or delayed batch must not strand results from other jobs.
      // Publication is still barred until every batch has been acknowledged.
      if (error instanceof SourceProcessingDeferred) retryAt = Math.min(retryAt, error.retryAt);
      else failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
  if (Number.isFinite(retryAt)) throw new SourceProcessingDeferred(retryAt);
}
