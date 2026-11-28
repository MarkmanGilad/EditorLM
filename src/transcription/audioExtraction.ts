import { execFile } from "node:child_process";
import type { SegmentWindow } from "./transcriptModel.js";

/**
 * Local audio work with the bundled minimal LGPL ffmpeg build (no ffprobe, no network).
 * Output is mono 16 kHz FLAC: lossless, encoded natively without external libraries, and
 * accepted by both providers. The original source file is only read, never modified.
 */
export const extractedMediaType = "audio/flac";
export const silenceThresholdDb = -50;
const silenceMinimumSeconds = 0.4;

export interface MediaProbe { durationMs: number; hasAudio: boolean; hasVideo: boolean }

function seconds(milliseconds: number): string { return (milliseconds / 1000).toFixed(3); }

export function probeArguments(input: string): string[] {
  return ["-hide_banner", "-nostdin", "-i", input, "-map", "0:a:0?", "-t", "0", "-f", "null", "-"];
}

export function silenceArguments(input: string): string[] {
  return ["-hide_banner", "-nostdin", "-i", input, "-vn", "-map", "0:a:0",
    "-af", `silencedetect=noise=${silenceThresholdDb}dB:d=${silenceMinimumSeconds}`, "-f", "null", "-"];
}

export function levelArguments(input: string, window: SegmentWindow): string[] {
  return ["-hide_banner", "-nostdin", "-ss", seconds(window.startMs), "-t", seconds(window.endMs - window.startMs), "-i", input,
    "-vn", "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"];
}

export function pieceArguments(input: string, window: SegmentWindow, output: string): string[] {
  return ["-hide_banner", "-nostdin", "-y", "-ss", seconds(window.startMs), "-t", seconds(window.endMs - window.startMs), "-i", input,
    "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "flac", "-f", "flac", output];
}

/** Reads the container duration and stream kinds from ffmpeg's input report. */
export function parseProbe(report: string): MediaProbe {
  const duration = /Duration: (\d+):(\d{2}):(\d{2})\.(\d{2})/.exec(report);
  const durationMs = duration
    ? ((Number(duration[1]) * 60 + Number(duration[2])) * 60 + Number(duration[3])) * 1000 + Number(duration[4]) * 10 : 0;
  return { durationMs, hasAudio: /Stream #\d+:\d+[^\n]*: Audio:/.test(report), hasVideo: /Stream #\d+:\d+[^\n]*: Video:/.test(report) };
}

/** Midpoints of detected silences, used only to choose where to cut. */
export function parseSilenceMidpoints(report: string): number[] {
  const midpoints: number[] = [];
  let start: number | undefined;
  for (const line of report.split(/\r?\n/)) {
    const begins = /silence_start: (-?[\d.]+)/.exec(line);
    if (begins) { start = Math.max(0, Number(begins[1])); continue; }
    const ends = /silence_end: ([\d.]+)/.exec(line);
    if (ends && start !== undefined) { midpoints.push(Math.round((start + Number(ends[1])) * 500)); start = undefined; }
  }
  return midpoints;
}

export function parseMaxVolume(report: string): number | undefined {
  const match = /max_volume: (-?(?:inf|[\d.]+)) dB/.exec(report);
  if (!match) return undefined;
  return match[1] === "-inf" ? -Infinity : Number(match[1]);
}

export type FfmpegRunner = (args: string[], signal?: AbortSignal) => Promise<{ code: number; stderr: string }>;

export function ffmpegRunner(executable: string): FfmpegRunner {
  return (args, signal) => new Promise((resolve, reject) => {
    execFile(executable, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, signal }, (error, _stdout, stderr) => {
      const code = error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? Number((error as { code: number }).code) : error ? -1 : 0;
      if (error && code === -1) reject(error); else resolve({ code, stderr: String(stderr) });
    });
  });
}

export class AudioExtractor {
  constructor(private readonly run: FfmpegRunner) {}

  async probe(input: string, signal?: AbortSignal): Promise<MediaProbe> {
    // Without an output stream ffmpeg exits non-zero, but the input report is complete.
    return parseProbe((await this.run(probeArguments(input), signal)).stderr);
  }

  async silences(input: string, signal?: AbortSignal): Promise<number[]> {
    const result = await this.run(silenceArguments(input), signal);
    if (result.code !== 0) throw new Error("media_decode_failed");
    return parseSilenceMidpoints(result.stderr);
  }

  /** A failed measurement yields undefined, which classifies an empty result as a visible gap. */
  async maxVolume(input: string, window: SegmentWindow, signal?: AbortSignal): Promise<number | undefined> {
    const result = await this.run(levelArguments(input, window), signal).catch(() => undefined);
    return result && result.code === 0 ? parseMaxVolume(result.stderr) : undefined;
  }

  async extractPiece(input: string, window: SegmentWindow, output: string, signal?: AbortSignal): Promise<void> {
    if ((await this.run(pieceArguments(input, window, output), signal)).code !== 0) throw new Error("media_decode_failed");
  }
}
