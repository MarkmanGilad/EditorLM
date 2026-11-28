import type { SegmentWindow } from "./transcriptModel.js";

export interface SegmentationOptions {
  /** Preferred segment length. The first version starts at 20 seconds; the quality check tunes it. */
  targetMs: number;
  /** Hard upper bound; also the widest time range a citation may show. */
  maximumMs: number;
  /** Shortest segment produced by a silence split, except the final remainder. */
  minimumMs: number;
}

export const defaultSegmentation: SegmentationOptions = { targetMs: 20_000, maximumMs: 30_000, minimumMs: 5_000 };

/**
 * Splits a recording into consecutive windows that cover it exactly. Silences are kept in the audio;
 * silence midpoints only choose where to cut. Without a usable silence, the cut falls at the maximum.
 */
export function planSegments(durationMs: number, silenceMidpointsMs: readonly number[], options: SegmentationOptions = defaultSegmentation): SegmentWindow[] {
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
