import type { SegmentWindow, TranscriptionProviderId } from "./transcriptModel.js";

export interface SegmentationOptions {
  /** Preferred piece length. */
  targetMs: number;
  /** Hard upper bound per request. */
  maximumMs: number;
  /** Shortest piece produced by a silence split, except the final remainder. */
  minimumMs: number;
}

/**
 * OpenAI returns no times, so its piece is the citation range: about 20 seconds, never above 30.
 * Azure returns phrase times and speakers, so long pieces keep speaker labels consistent and bound
 * the cost of a lost response. The quality check tunes both.
 */
export const providerSegmentation: Record<TranscriptionProviderId, SegmentationOptions> = {
  openai: { targetMs: 20_000, maximumMs: 30_000, minimumMs: 5_000 },
  // 30 minutes of mono 16 kHz FLAC stays well inside the gateway's per-request bound.
  azure: { targetMs: 25 * 60_000, maximumMs: 30 * 60_000, minimumMs: 5 * 60_000 },
};

/**
 * Splits a recording into consecutive windows that cover it exactly. Silences are kept in the audio;
 * silence midpoints only choose where to cut. Without a usable silence, the cut falls at the maximum.
 */
export function planSegments(durationMs: number, silenceMidpointsMs: readonly number[], options: SegmentationOptions = providerSegmentation.openai): SegmentWindow[] {
  const { targetMs, maximumMs, minimumMs } = options;
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) throw new Error("invalid_media_duration");
  if (!(minimumMs > 0 && minimumMs <= targetMs && targetMs <= maximumMs)) throw new Error("invalid_segmentation_options");
  const silences = [...new Set(silenceMidpointsMs.filter(value => Number.isFinite(value)).map(Math.round))].sort((a, b) => a - b);
  const windows: SegmentWindow[] = [];
  let start = 0;
  while (durationMs - start > maximumMs) {
    const candidates = silences.filter(point => point >= start + minimumMs && point <= start + maximumMs);
    const preferred = start + targetMs;
    const cut = candidates.length
      ? candidates.reduce((best, point) => Math.abs(point - preferred) < Math.abs(best - preferred) ? point : best)
      : start + maximumMs;
    windows.push({ startMs: start, endMs: cut });
    start = cut;
  }
  windows.push({ startMs: start, endMs: durationMs });
  return windows;
}
