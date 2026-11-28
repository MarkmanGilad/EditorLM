import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { assertCanonicalWriterAvailable, fileSha256, readSourceRegistry, safeProjectFile, saveSourceRegistry, withRegistryLock } from "../sources/sourceRegistry.js";
import { coverageAdapter } from "../shared/sourceCoverage.js";
import type { CanonicalTranscript, Transcript } from "./transcriptModel.js";

export class TranscriptPublicationError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

/** Gaps that keep a transcript from being complete; silence is covered, not a gap. */
export function transcriptGaps(transcript: Transcript) {
  return transcript.pieces.filter(piece => piece.status === "pending" || piece.status === "failed" || piece.status === "unclear_audio")
    .map(piece => ({ piece: piece.index, startMs: piece.startMs, endMs: piece.endMs, status: piece.status }));
}

/** Speech coverage only: the picture of a video is outside this transcription and is stated in the scope. */
export function transcriptCoverage(transcript: Transcript, canonicalTextSha256: string, locationMapSha256: string) {
  const gaps = transcriptGaps(transcript);
  return {
    schemaVersion: 1, adapter: coverageAdapter("media"), sourceSha256: transcript.mediaSha256, canonicalTextSha256, locationMapSha256,
    scope: { kind: "whole", context: "Machine transcription of the audio track",
      description: transcript.audioTrackOnly ? "Audio track only; the video picture is not transcribed or described." : "Complete audio recording." },
    tool: { name: `EditorLM transcription (${transcript.provider})`, version: "1" },
    domains: [{ id: "speech", domain: "speech", status: gaps.length ? "pending" : "reviewed", scanned: true, presence: "present",
      capabilities: ["detect", "extract"], basis: "Every part of the recording was transcribed or measured as silence.",
      note: gaps.length ? `${gaps.length} part(s) of the recording have no transcript yet; see the visible transcript.` : "Machine transcription; listening checks are separate." }],
  };
}

/**
 * Publishes the active transcript as the source's canonical text, bound to the media version
 * it was made from. One line per segment; each maps to its time range. Immutable artifacts are
 * written first and committed by one registry update, so readers never pair generations.
 */
export async function publishTranscript(root: string, source: string, transcript: Transcript, canonical: CanonicalTranscript) {
  if (!canonical.text.trim()) throw new TranscriptPublicationError("transcript_empty", "The recording has no transcribed speech yet.");
  return withRegistryLock(root, async () => {
    const registry = await readSourceRegistry(root);
    const record = registry.sources[source];
    if (!record) throw new TranscriptPublicationError("source_not_registered", "Source is not registered.");
    assertCanonicalWriterAvailable(record);
    if (record.sourceId !== transcript.sourceId || record.sourceSha256 !== transcript.mediaSha256) {
      throw new TranscriptPublicationError("transcript_stale", "The recording changed after it was transcribed; transcribe the current version.");
    }
    const original = await safeProjectFile(root, source);
    if (await fileSha256(original) !== transcript.mediaSha256) throw new TranscriptPublicationError("transcript_stale", "The recording changed during publication.");
    const gaps = transcriptGaps(transcript);
    const canonicalTextSha256 = sha(canonical.text);
    const entriesSha256 = sha(JSON.stringify(canonical.entries));
    const previous = record.lastProcessed;
    // Saving an unchanged transcript (for example EditorLM's own rewrite of the visible file) adds no revision.
    if (previous?.kind === "media-transcribed" && previous.sourceSha256 === transcript.mediaSha256 && previous.canonicalTextSha256 === canonicalTextSha256
      && previous.transcription?.provider === transcript.provider && previous.transcription?.entriesSha256 === entriesSha256
      && JSON.stringify(previous.transcription?.gaps) === JSON.stringify(gaps)) {
      return { source, parsedTextPath: previous.parsedTextPath, locationMapPath: previous.locationMapPath, complete: gaps.length === 0, gaps, unchanged: true };
    }
    const stem = path.posix.parse(source).name;
    const slug = stem.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "source";
    const relative = `.editorlm/processed/${slug}--${sha(source).slice(0, 12)}/transcript/${randomUUID()}`;
    const directory = path.join(root, ...relative.split("/"));
    await fs.mkdir(directory, { recursive: true });
    const resolved = await fs.realpath(directory);
    if (path.relative(await fs.realpath(root), resolved).startsWith("..")) throw new TranscriptPublicationError("transcript_path_invalid", "Transcript directory must remain inside the project.");
    const parsedTextPath = `${relative}/parsed-text.txt`;
    const locationMapPath = `${relative}/location-map.json`;
    await fs.writeFile(path.join(directory, "parsed-text.txt"), canonical.text, "utf8");
    const map = `${JSON.stringify({ schemaVersion: 4, format: "media", sourcePath: source, sourceSha256: transcript.mediaSha256,
      canonicalTextSha256, parsedTextPath, provider: transcript.provider, audioTrackOnly: transcript.audioTrackOnly,
      entries: canonical.entries }, null, 2)}\n`;
    await fs.writeFile(path.join(directory, "location-map.json"), map, "utf8");
    const locationMapSha256 = sha(map);
    const stats = await fs.stat(original);
    const lines = canonical.text.split("\n").length - (canonical.text.endsWith("\n") ? 1 : 0);
    const now = new Date().toISOString();
    record.format = "media";
    record.lastProcessed = {
      sourceSha256: transcript.mediaSha256, sourceModifiedAtMs: stats.mtimeMs, sourceSizeBytes: stats.size, processedAt: now,
      processorVersion: 1, kind: "media-transcribed", characterCount: canonical.text.length, lineCount: lines,
      estimatedTokenCount: Math.max(1, Math.ceil(canonical.text.length / 4)), structuralUnitCount: canonical.entries.length,
      parsedTextPath, locationMapPath, locationMapSha256, canonicalTextSha256,
      textOrigin: canonical.entries.some(entry => entry.textOrigin === "user_supplied") ? "audio_transcription_corrected" : "audio_transcription",
      transcription: { provider: transcript.provider, durationMs: transcript.durationMs, audioTrackOnly: transcript.audioTrackOnly, gaps, entriesSha256 },
      coverage: transcriptCoverage(transcript, canonicalTextSha256, locationMapSha256),
    };
    record.lastAttempt = { at: now, outcome: "processed" };
    if (record.navigation) { record.navigation.complete = false; record.navigation.stale = true; }
    const refreshError = await saveSourceRegistry(root, registry);
    return { source, parsedTextPath, locationMapPath, complete: gaps.length === 0, gaps, ...(refreshError ? { refreshError } : {}) };
  });
}
