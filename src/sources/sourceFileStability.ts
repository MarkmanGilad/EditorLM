import * as fs from "node:fs/promises";
import { fileSha256, safeProjectFile } from "./sourceRegistry.js";
export const sourceStabilitySampleMs = 200;
export const maximumSourceStabilityAttempts = 4;
// A synchronized or atomically replaced file can retain its exact size and
// mtime. Registration and the read-only Explorer projection must agree.
export function sourceFileStamp(stats: Awaited<ReturnType<typeof fs.stat>>): string {
  return [stats.dev, stats.ino, stats.ctimeMs, stats.mtimeMs].join(":");
}

export class SourceFileUnstableError extends Error {
  readonly code = "source_file_unstable";
}
export const sameSourceFileStats = (a: Awaited<ReturnType<typeof fs.stat>>, b: Awaited<ReturnType<typeof fs.stat>>) =>
  a.isFile() && b.isFile() && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.dev === b.dev && a.ino === b.ino;

/** Run outside the registry lock. Publication still verifies the source again;
 * this guard prevents starting costly work on an observed in-progress save. */
export async function observeStableSource(root: string, source: string, expectedSha256: string,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, sourceStabilitySampleMs))): Promise<void> {
  try {
    const target = await safeProjectFile(root, source);
    const before = await fs.stat(target);
    await pause();
    const sampled = await fs.stat(target);
    if (!sameSourceFileStats(before, sampled)) throw new SourceFileUnstableError("The source is still being saved; waiting for a stable file.");
    const hash = await fileSha256(target);
    const after = await fs.stat(target);
    if (!sameSourceFileStats(sampled, after) || hash !== expectedSha256) throw new SourceFileUnstableError("The source changed during sampling; waiting for current registration.");
  } catch (error) {
    if (["ENOENT", "EBUSY", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw new SourceFileUnstableError("The source is temporarily missing or locked; waiting for local access.");
    }
    throw error;
  }
}
