import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileSha256, readSourceRegistry, safeProjectFile, type SourceRegistry } from "../sources/sourceRegistry.js";
import { canonicalEvidenceSourcePath } from "../core/projectLayout.js";
import { getSourceFormat } from "../shared/sourceFormats.js";
import { visibleTranscriptPath } from "./visibleTranscript.js";

/**
 * A citation link to a time range of a recording. It binds the source identity and the media
 * version, not the canonical revision, so correcting a word keeps the link valid while replacing
 * the file with another one of the same name does not.
 */
export interface MediaRangeIdentity { sourceId: string; versionId: string }
export interface MediaRangeTarget { relativePath: string; absolutePath: string; startMs: number; endMs: number }
export type MediaRangeResolution =
  | { status: "current"; target: MediaRangeTarget }
  | { status: "version_changed"; currentTarget: MediaRangeTarget; reason: string };

const maximumMs = 1_000 * 3600 * 1000;

export function buildMediaRangeLink(identity: MediaRangeIdentity, startMs: number, endMs: number, projectId?: string): string {
  const parameters = new URLSearchParams({ sourceId: identity.sourceId, versionId: identity.versionId, start: String(startMs), end: String(endMs) });
  parseMediaRangeQuery(parameters.toString());
  if (projectId !== undefined) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(projectId)) throw new Error("Invalid project identity.");
    parameters.set("projectId", projectId);
    return `editorlm://editorlm.editorlm/open-media?${parameters}`;
  }
  return `vscode://editorlm.editorlm/open-media?${parameters.toString()}`;
}

export function parseMediaRangeQuery(query: string): MediaRangeIdentity & { startMs: number; endMs: number } {
  const parameters = new URLSearchParams(query);
  const keys = [...parameters.keys()];
  if (keys.length !== 4 || ["sourceId", "versionId", "start", "end"].some(key => parameters.getAll(key).length !== 1)) throw new Error("Invalid recording link.");
  const sourceId = parameters.get("sourceId")!, versionId = parameters.get("versionId")!;
  const startMs = Number(parameters.get("start")), endMs = Number(parameters.get("end"));
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sourceId) || !/^[A-Za-z0-9_-]{1,128}$/.test(versionId)
    || !/^\d{1,13}$/.test(parameters.get("start")!) || !/^\d{1,13}$/.test(parameters.get("end")!)
    || startMs >= endMs || endMs > maximumMs) throw new Error("Invalid recording link.");
  return { sourceId, versionId, startMs, endMs };
}

export async function resolveMediaRangeLink(root: string, query: string, snapshot?: SourceRegistry): Promise<MediaRangeResolution> {
  const request = parseMediaRangeQuery(query);
  return resolveRange(root, request.sourceId, request.startMs, request.endMs, record => record.currentVersion === request.versionId, snapshot);
}

/**
 * A range chosen in a visible transcript. The transcript names the media it was made from, so a
 * line in a transcript of a replaced recording warns exactly like an old citation link.
 */
export async function resolveTranscriptRange(root: string, range: { sourceId: string; mediaSha256: string; startMs: number; endMs: number }, snapshot?: SourceRegistry): Promise<MediaRangeResolution> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(range.sourceId) || !/^[a-f0-9]{64}$/.test(range.mediaSha256)
    || !Number.isSafeInteger(range.startMs) || !Number.isSafeInteger(range.endMs) || range.startMs < 0 || range.startMs >= range.endMs || range.endMs > maximumMs) {
    throw new Error("Invalid recording range.");
  }
  return resolveRange(root, range.sourceId, range.startMs, range.endMs, record => record.versions?.[record.currentVersion]?.sourceSha256 === range.mediaSha256, snapshot);
}

async function resolveRange(root: string, sourceId: string, startMs: number, endMs: number,
  isCurrent: (record: SourceRegistry["sources"][string]) => boolean, snapshot?: SourceRegistry): Promise<MediaRangeResolution> {
  const request = { sourceId, startMs, endMs };
  const registry = snapshot ?? await readSourceRegistry(root);
  const entry = Object.entries(registry.sources).find(([, record]) => record.sourceId === request.sourceId);
  if (!entry) {
    if (Object.hasOwn(registry.deletedSources, request.sourceId)) throw new Error("The recording referenced by this link was deleted.");
    throw new Error("The recording in this link is not registered.");
  }
  const [source, record] = entry;
  if (Object.hasOwn(registry.unresolvedIdentities, source)) throw new Error("Resolve the source identity before opening it as evidence.");
  if (canonicalEvidenceSourcePath(source) !== source || getSourceFormat(source) !== "media") throw new Error("The registered target is not a recording.");
  const absolutePath = await safeProjectFile(root, source);
  const target = { relativePath: source, absolutePath, startMs: request.startMs, endMs: request.endMs };
  const current = record.versions?.[record.currentVersion];
  if (!current || await fileSha256(absolutePath) !== current.sourceSha256) {
    throw new Error("The recording changed since registration; wait for it to be registered again, then retry.");
  }
  if (!isCurrent(record)) {
    return { status: "version_changed", currentTarget: target,
      reason: "This reference belongs to an earlier version of the recording. The file was replaced, so the cited moment may be elsewhere in the current recording." };
  }
  return { status: "current", target };
}

/** The transcript line of a segment, for a plain editor link such as work/transcripts/a.mp4.md#L12. */
export async function transcriptLineLinks(root: string, source: string, segmentIds: number[]): Promise<Map<number, string>> {
  const relative = visibleTranscriptPath(source);
  const links = new Map<number, string>();
  let text: string;
  try { text = await fs.readFile(path.join(root, ...relative.split("/")), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return links; throw error; }
  const wanted = new Set(segmentIds);
  text.split(/\r?\n/).forEach((line, index) => {
    const id = Number(/^\[#(\d+) /.exec(line)?.[1]);
    if (wanted.has(id) && !links.has(id)) links.set(id, `${relative}#L${index + 1}`);
  });
  return links;
}
