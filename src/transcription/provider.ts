import type { ProviderResult, TranscriptionProviderId } from "./transcriptModel.js";

export interface TranscriptionRequest {
  /** Opaque, client-generated job ID; repeating it never creates a second charge. */
  jobId: string;
  /** Opaque ID of the recording version, shared by its pieces, for cumulative charging. */
  recordingId: string;
  provider: TranscriptionProviderId;
  bytes: Uint8Array;
  sha256: string;
  mediaType: string;
  durationMs: number;
  language?: string;
}

export type TranscriptionResponse =
  | { status: "succeeded"; result: ProviderResult; resultSha256: string }
  | { status: "running" };

/**
 * The client's only boundary toward transcription. Provider adapters live in the EditorLM gateway;
 * the workspace never holds a provider key and depends on ProviderResult alone.
 */
export type TranscriptionRates = Record<TranscriptionProviderId, string | null>;

/** A local recheck grants no upload. A guard called with no stage is the final pre-transport guard. */
export type TranscriptionUploadGuard = (stage?: "check" | "dispatch") => Promise<void>;

export interface TranscriptionGateway {
  /** Enabled rates from the account gateway, in integer microcredits per audio minute. */
  creditRates?(signal?: AbortSignal): Promise<TranscriptionRates>;
  submit(request: TranscriptionRequest, signal?: AbortSignal, beforeUpload?: TranscriptionUploadGuard): Promise<TranscriptionResponse>;
  /** Recovers a result the gateway still retains, without sending audio again. */
  poll(jobId: string, signal?: AbortSignal): Promise<TranscriptionResponse>;
  acknowledge(jobId: string, resultSha256: string, signal?: AbortSignal): Promise<{ status: "acknowledged" }>;
}

export class TranscriptionGatewayError extends Error {
  constructor(readonly code: string, readonly retryable = false, readonly retryAfterMs = 0) { super(code); }
}
