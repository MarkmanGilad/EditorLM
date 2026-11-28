import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../shared/atomicWrite.js";
import { fileSha256, readSourceRegistry, safeProjectFile } from "../sources/sourceRegistry.js";
import type { FfmpegRunner } from "./audioExtraction.js";
import { clockTime } from "./transcriptModel.js";

export class ClipExportError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface ClipRequest {
  sourcePath: string;
  startMs: number;
  endMs: number;
  /** Video sources only: save the sound without the picture. */
  audioOnly: boolean;
  /** The media version the user chose the range in; a replaced file is refused. */
  versionId: string;
}

export interface ClipRecord extends ClipRequest {
  path: string;
  sourceId: string;
  mediaSha256: string;
  kind: "audio" | "video";
  createdAt: string;
}

const videoExtensions = new Set([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi"]);
const videoContainers: Record<string, { extension: string; muxer: string }> = {
  ".mp4": { extension: ".mp4", muxer: "mp4" }, ".m4v": { extension: ".mp4", muxer: "mp4" }, ".mov": { extension: ".mov", muxer: "mov" },
  ".mkv": { extension: ".mkv", muxer: "matroska" }, ".webm": { extension: ".webm", muxer: "webm" }, ".avi": { extension: ".mkv", muxer: "matroska" },
};

export const clipsDirectory = "work/clips";
const seconds = (ms: number) => (ms / 1000).toFixed(3);

/**
 * Sound is re-encoded to AAC exactly at the chosen bounds. Video is copied without re-encoding,
 * starting at the key frame before the chosen start, so the first words are whole and picture and
 * sound stay in sync; the exact chosen times are recorded separately.
 */
export function clipArguments(input: string, request: Pick<ClipRequest, "startMs" | "endMs">, output: string, video: { muxer: string } | undefined): string[] {
  const timing = ["-ss", seconds(request.startMs), "-t", seconds(request.endMs - request.startMs)];
  if (!video) {
    return ["-hide_banner", "-nostdin", "-y", ...timing, "-i", input, "-map", "0:a:0", "-vn", "-sn", "-dn",
      "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "ipod", output];
  }
  return ["-hide_banner", "-nostdin", "-y", ...timing, "-i", input, "-map", "0:v:0", "-map", "0:a:0", "-sn", "-dn",
    "-c", "copy", "-avoid_negative_ts", "make_zero", ...(video.muxer === "mp4" || video.muxer === "mov" ? ["-movflags", "+faststart"] : []),
    "-f", video.muxer, output];
}

/** Suggested name: source name and range, with characters that every file system accepts. */
export function clipFileName(sourcePath: string, startMs: number, endMs: number, extension: string): string {
  const stem = path.posix.parse(sourcePath).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "clip";
  const clock = (ms: number) => clockTime(ms).replace(/:/g, "-");
  return `${stem} ${clock(startMs)}–${clock(Math.ceil(endMs / 1000) * 1000)}${extension}`;
}

async function unusedName(root: string, name: string): Promise<string> {
  const { name: stem, ext } = path.parse(name);
  for (let attempt = 1; attempt < 1000; attempt++) {
    const candidate = `${clipsDirectory}/${attempt === 1 ? name : `${stem} (${attempt})${ext}`}`;
    try { await fs.access(path.join(root, ...candidate.split("/"))); }
    catch { return candidate; }
  }
  throw new ClipExportError("clip_name_unavailable", "Too many clips with this name; rename earlier clips and retry.");
}

export function clipsStatePath(root: string): string {
  return path.join(root, ".editorlm", "state", "clips.json");
}

export async function readClipRecords(root: string): Promise<ClipRecord[]> {
  try {
    const value = JSON.parse(await fs.readFile(clipsStatePath(root), "utf8"));
    if (value?.schemaVersion !== 1 || !Array.isArray(value.clips)) throw new Error("clips_state_invalid");
    return value.clips;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function exportClip(root: string, request: ClipRequest, run: FfmpegRunner, signal?: AbortSignal): Promise<ClipRecord> {
  if (!Number.isSafeInteger(request.startMs) || !Number.isSafeInteger(request.endMs) || request.startMs < 0 || request.endMs - request.startMs < 200) {
    throw new ClipExportError("clip_range_invalid", "Choose a range of at least 0.2 seconds.");
  }
  const registry = await readSourceRegistry(root);
  const record = registry.sources[request.sourcePath];
  if (!record?.sourceId || !record.sourceSha256) throw new ClipExportError("source_not_registered", "The recording is not registered.");
  if (record.currentVersion !== request.versionId) throw new ClipExportError("clip_source_changed", "The recording was replaced after the range was chosen. Choose the range again.");
  const input = await safeProjectFile(root, request.sourcePath);
  if (await fileSha256(input) !== record.sourceSha256) throw new ClipExportError("clip_source_changed", "The recording changed; wait for it to be registered again.");
  const sourceExtension = path.extname(request.sourcePath).toLowerCase();
  const video = videoExtensions.has(sourceExtension) && !request.audioOnly ? videoContainers[sourceExtension] : undefined;
  const relative = await unusedName(root, clipFileName(request.sourcePath, request.startMs, request.endMs, video?.extension ?? ".m4a"));
  const target = path.join(root, ...relative.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.partial${path.extname(target)}`);
  try {
    const result = await run(clipArguments(input, request, temporary, video), signal);
    if (result.code !== 0) throw new ClipExportError("clip_export_failed", "EditorLM could not save this clip from the recording.");
    await fs.rename(temporary, target).catch(async error => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new ClipExportError("clip_name_unavailable", "A file with this name appeared meanwhile; retry.");
    });
  } finally { await fs.unlink(temporary).catch(() => {}); }
  const clip: ClipRecord = { ...request, path: relative, sourceId: record.sourceId, mediaSha256: record.sourceSha256,
    kind: video ? "video" : "audio", createdAt: new Date().toISOString() };
  await fs.mkdir(path.dirname(clipsStatePath(root)), { recursive: true });
  await atomicWrite(clipsStatePath(root), `${JSON.stringify({ schemaVersion: 1, clips: [...await readClipRecords(root), clip] }, null, 2)}\n`);
  return clip;
}
