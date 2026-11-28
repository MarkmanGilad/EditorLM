import type { ProviderSegmentResult } from "./transcriptModel.js";

/**
 * The only boundary that knows a transcription provider. The client, locations, visible transcript
 * and billing depend on ProviderSegmentResult alone, so a provider can be replaced without changing them.
 * The real adapter runs in the EditorLM gateway; the workspace never holds a provider key.
 */
export interface TranscriptionProvider {
  readonly id: string;
  /** Whether the provider labels speakers; route A (gpt-transcribe) does not. */
  readonly speakers: boolean;
  transcribe(audio: { bytes: Uint8Array; mediaType: string; durationMs: number; language?: string }): Promise<ProviderSegmentResult>;
}

/** Deterministic test provider. Never used outside tests and local development. */
export class ScriptedTranscriptionProvider implements TranscriptionProvider {
  readonly id = "scripted";
  readonly speakers: boolean;
  calls = 0;
  constructor(private readonly replies: Array<ProviderSegmentResult | Error>, speakers = false) { this.speakers = speakers; }
  async transcribe(): Promise<ProviderSegmentResult> {
    const reply = this.replies[this.calls++];
    if (reply === undefined) throw new Error("scripted_provider_exhausted");
    if (reply instanceof Error) throw reply;
    return reply;
  }
}
