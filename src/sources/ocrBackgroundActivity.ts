import * as fs from "node:fs/promises";
import * as path from "node:path";
import { constants } from "node:fs";
import type { IdleWorkState } from "../core/cloudIdleSession.js";

const uuid = /^[a-f0-9-]{36}$/, hash = /^[a-f0-9]{64}$/;
function requireState(value: unknown): asserts value { if (!value) throw new Error("ocr_activity_unknown"); }
function object(value: unknown): Record<string, any> {
  requireState(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, any>;
}
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const stamp = (s: Awaited<ReturnType<typeof fs.lstat>>) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");

/** Read only the existing OCR producer's request/journal metadata. A queued
 * request is checked separately in the source registry. Never submit, resume,
 * acknowledge, repair or inspect document/result contents from an idle probe. */
export async function durableOcrActivity(root: string): Promise<IdleWorkState> {
  try {
    const base = await fs.realpath(root), seen = new Map<string, string>();
    const observe = async (file: string, directory: boolean) => {
      const info = await fs.lstat(file);
      requireState(!info.isSymbolicLink() && (directory ? info.isDirectory() : info.isFile() && info.nlink === 1));
      seen.set(file, stamp(info));
      return info;
    };
    const managed = path.join(base, ".editorlm");
    try { await observe(managed, true); } catch (error) { if (absent(error)) return "idle"; throw error; }
    const jobs = path.join(managed, "ocr-jobs");
    try { await observe(jobs, true); } catch (error) { if (absent(error)) return "idle"; throw error; }
    const read = async (file: string, limit: number) => {
      const before = await observe(file, false); requireState(before.size <= limit);
      const input = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        requireState(stamp(await input.stat()) === stamp(before));
        const buffer = Buffer.alloc(limit + 1);
        const result = await input.read(buffer, 0, buffer.length, 0);
        requireState(result.bytesRead <= limit && stamp(await input.stat()) === stamp(before));
        return object(JSON.parse(buffer.subarray(0, result.bytesRead).toString("utf8")));
      } finally { await input.close(); }
    };
    const requests = await fs.readdir(jobs); requireState(requests.length <= 4096);
    const providers = new Map<string, { binding: string; result?: string; acknowledged?: string }>();
    let batches = 0;
    for (const request of requests) {
      requireState(uuid.test(request));
      const folder = path.join(jobs, request); await observe(folder, true);
      const descriptor = await read(path.join(folder, "request.json"), 1024 * 1024);
      const binding = object(descriptor.binding), language = object(descriptor.languageSelection);
      requireState(typeof binding.sourceId === "string" && binding.sourceId.length > 0 && binding.sourceId.length <= 128
        && typeof binding.versionId === "string" && /^v[1-9]\d*$/.test(binding.versionId)
        && typeof binding.sourceSha256 === "string" && hash.test(binding.sourceSha256)
        && typeof descriptor.signature === "string" && hash.test(descriptor.signature)
        && Array.isArray(language.selectedCodes) && language.selectedCodes.length > 0 && language.selectedCodes.length <= 32
        && language.selectedCodes.every((code: unknown) => typeof code === "string" && /^[a-z_]{2,12}$/.test(code))
        && (language.locale === null || typeof language.locale === "string" && language.locale.length <= 32)
        && typeof language.mode === "string" && language.mode.length <= 64
        && Array.isArray(descriptor.batches) && descriptor.batches.length <= 10000 && Array.isArray(descriptor.pages));
      batches += descriptor.batches.length; requireState(batches <= 20000);
      const pages = new Set<number>();
      for (const [index, value] of descriptor.batches.entries()) {
        const batch = object(value), stem = `batch-${String(index).padStart(4, "0")}`;
        requireState(batch.index === index && batch.payload === `${stem}.payload` && batch.result === `${stem}.result.json`
          && typeof batch.sha256 === "string" && hash.test(batch.sha256)
          && Number.isSafeInteger(batch.bytes) && batch.bytes > 0 && batch.bytes <= 32 * 1024 * 1024
          && ["application/pdf", "image/tiff"].includes(batch.contentType)
          && Array.isArray(batch.pages) && batch.pages.length > 0 && batch.pages.length <= 16);
        for (const page of batch.pages) {
          requireState(Number.isSafeInteger(page) && page > 0 && !pages.has(page)); pages.add(page);
        }
        let journal: Record<string, any>;
        try { journal = await read(path.join(folder, `${stem}.job.json`), 4096); }
        catch (error) {
          // The producer writes a submitting journal before any provider call.
          // An unstarted descriptor alone is not a live remote operation.
          if (absent(error)) continue;
          throw error;
        }
        requireState(typeof journal.id === "string" && uuid.test(journal.id)
          && ["submitting", "running", "saved", "acknowledged"].includes(journal.phase)
          && Number.isSafeInteger(journal.failures) && journal.failures >= 0
          && Number.isFinite(journal.retryAt) && journal.retryAt >= 0);
        const identity = JSON.stringify([binding.sourceId, binding.versionId, binding.sourceSha256,
          descriptor.signature, language.selectedCodes, language.locale, language.mode,
          batch.sha256, batch.bytes, batch.contentType, batch.pages]);
        const prior = providers.get(journal.id);
        requireState(!prior || prior.binding === identity);
        const provider = prior ?? { binding: identity };
        if (["saved", "acknowledged"].includes(journal.phase)) {
          requireState(typeof journal.resultSha256 === "string" && hash.test(journal.resultSha256)
            && (!provider.result || provider.result === journal.resultSha256));
          provider.result = journal.resultSha256;
        }
        if (journal.phase === "acknowledged") {
          requireState(typeof journal.resultSha256 === "string" && hash.test(journal.resultSha256)
            && (!provider.acknowledged || provider.acknowledged === journal.resultSha256));
          const result = await observe(path.join(folder, batch.result), false);
          requireState(result.size > 0 && result.size <= 128 * 1024 * 1024);
          provider.acknowledged = journal.resultSha256;
        }
        // Explicit retries reuse a provider id. An acknowledged matching copy
        // completes that same job; old copied journals cannot block forever.
        providers.set(journal.id, provider);
      }
      requireState(JSON.stringify([...pages].sort((a, b) => a - b)) === JSON.stringify(descriptor.pages));
    }
    for (const [file, before] of seen) requireState(stamp(await fs.lstat(file)) === before);
    return [...providers.values()].some(job => !job.acknowledged) ? "busy" : "idle";
  } catch { return "unknown"; }
}
