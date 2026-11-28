/**
 * Transcription usage is measured in milliseconds of submitted audio and charged from the
 * recording's cumulative duration: round the cumulative total once, then subtract the previous
 * rounded total. This mirrors editorlm_private.credit_usage_delta, so splitting a recording into
 * pieces, retries and resumes can never add a charge.
 */
export function cumulativeUsageDelta(beforeMs: bigint, afterMs: bigint, rateUnits: bigint, basisQuantity: bigint): bigint {
  if (beforeMs < 0n || afterMs < beforeMs || rateUnits <= 0n || basisQuantity <= 0n) throw new Error("invalid_transcription_usage");
  const rounded = (quantity: bigint) => (quantity * rateUnits + basisQuantity - 1n) / basisQuantity;
  return rounded(afterMs) - rounded(beforeMs);
}

export interface RecordingUsage {
  /** Segment IDs already charged for this media version. */
  chargedSegmentIds: number[];
  chargedMs: number;
}

export function emptyRecordingUsage(): RecordingUsage {
  return { chargedSegmentIds: [], chargedMs: 0 };
}

/**
 * Charges one durably saved segment. A segment that was already charged returns a zero delta, so
 * a retry, a resume or a reused gateway result cannot be billed twice.
 */
export function chargeSavedSegment(usage: RecordingUsage, segment: { id: number; startMs: number; endMs: number },
  rate: { rateUnits: bigint; basisQuantity: bigint }): { usage: RecordingUsage; delta: bigint } {
  if (usage.chargedSegmentIds.includes(segment.id)) return { usage, delta: 0n };
  const duration = segment.endMs - segment.startMs;
  if (!Number.isSafeInteger(duration) || duration <= 0) throw new Error("invalid_segment_duration");
  const after = usage.chargedMs + duration;
  return {
    usage: { chargedSegmentIds: [...usage.chargedSegmentIds, segment.id], chargedMs: after },
    delta: cumulativeUsageDelta(BigInt(usage.chargedMs), BigInt(after), rate.rateUnits, rate.basisQuantity),
  };
}
