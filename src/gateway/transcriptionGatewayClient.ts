import { serviceDeployment } from "./serviceDeployment.js";
import { boundedJson } from "./transportPolicy.js";
import type { EditorLmGatewaySessionProvider } from "./embeddingGatewayClient.js";
import { TranscriptionGatewayError, type TranscriptionGateway, type TranscriptionRequest, type TranscriptionResponse, type TranscriptionRates } from "../transcription/provider.js";
import type { ProviderResult } from "../transcription/transcriptModel.js";

/** The account service proxies the sandbox gateway on the same authenticated origin. */
function transcriptionGatewayOrigin(): string {
  const target = serviceDeployment();
  if (target.name !== "credits-new-azure") throw new TranscriptionGatewayError("transcription_provider_unavailable");
  return target.origins["account-web"] + "/editorlm-transcription";
}

const publicCodes = ["transcription_consent_required", "transcription_allowance_required", "transcription_provider_unavailable",
  "transcription_submission_unknown", "transcription_result_expired", "transcription_unavailable", "transcription_audio_rejected",
  "transcription_provider_failed", "transcription_request_invalid", "transcription_request_not_found"];
// A lost answer, an expired retention or a busy service are resolved by resubmitting the same job.
const resubmit = new Set(["transcription_submission_unknown", "transcription_result_expired", "transcription_unavailable"]);

export class TranscriptionGatewayClient implements TranscriptionGateway {
  constructor(private readonly session: EditorLmGatewaySessionProvider, private readonly transport: typeof fetch = fetch) {}

  private async send(id: string | null, method: string, suffix: string, signal: AbortSignal | undefined,
    body?: Uint8Array | string, headers: Record<string, string> = {}, refreshed = false,
    beforeUpload?: () => Promise<void>): Promise<Record<string, unknown>> {
    if (id !== null && !/^[a-f0-9-]{36}$/.test(id)) throw new TranscriptionGatewayError("transcription_request_invalid");
    let response: Response;
    const signals = [AbortSignal.timeout(20 * 60_000), ...(signal ? [signal] : [])];
    const origin = transcriptionGatewayOrigin();
    const path = id === null ? "/v1/status" : `/v1/transcriptions/${id}${suffix}`;
    const pending = AbortSignal.any(signals);
    pending.throwIfAborted();
    const token = await this.session.getActiveAccessToken(refreshed).catch(() => {
      signal?.throwIfAborted();
      throw new TranscriptionGatewayError("transcription_unavailable", true);
    });
    pending.throwIfAborted();
    // Revalidate after both admission and token retrieval. A local denial is not a transport failure to retry.
    if (beforeUpload) await beforeUpload();
    pending.throwIfAborted();
    try {
      response = await this.transport(origin + path, {
        method, body: body as RequestInit["body"], headers: { ...headers, Authorization: `Bearer ${token}` },
        redirect: "error", signal: pending,
      });
      pending.throwIfAborted();
    } catch {
      signal?.throwIfAborted();
      throw new TranscriptionGatewayError("transcription_unavailable", true);
    }
    if (response.status === 401 && !refreshed) {
      await response.body?.cancel();
      pending.throwIfAborted();
      return this.send(id, method, suffix, signal, body, headers, true, beforeUpload);
    }
    const value = await boundedJson(response, 16 * 1024 * 1024).catch(() => {
      throw new TranscriptionGatewayError("transcription_response_invalid", response.status >= 500);
    }) as Record<string, unknown>;
    pending.throwIfAborted();
    if (!response.ok) {
      const code = typeof value.code === "string" && publicCodes.includes(value.code) ? value.code : "transcription_unavailable";
      const seconds = Number(response.headers.get("retry-after"));
      throw new TranscriptionGatewayError(code, resubmit.has(code) || response.status === 429,
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : 0);
    }
    return value;
  }

  async creditRates(signal?: AbortSignal): Promise<TranscriptionRates> {
    const status = await this.send(null, "GET", "", signal);
    if (status.balanceUnit !== "microcredits" || !status.providers || typeof status.providers !== "object") {
      throw new TranscriptionGatewayError("transcription_response_invalid");
    }
    const rates: TranscriptionRates = { openai: null, azure: null };
    for (const provider of ["openai", "azure"] as const) {
      const entry = (status.providers as Record<string, { enabled?: unknown; microcreditsPerMinute?: unknown }>)[provider];
      if (entry?.enabled === false) continue;
      if (entry?.enabled !== true || typeof entry.microcreditsPerMinute !== "string" ||
          !/^[1-9][0-9]{0,17}$/.test(entry.microcreditsPerMinute)) {
        throw new TranscriptionGatewayError("transcription_response_invalid");
      }
      rates[provider] = entry.microcreditsPerMinute;
    }
    return rates;
  }

  private reply(value: Record<string, unknown>): TranscriptionResponse {
    if (value.status === "running") return { status: "running" };
    const result = value.result as ProviderResult | undefined;
    if (value.status !== "succeeded" || !result || !Array.isArray(result.phrases) || typeof value.resultSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(value.resultSha256)) throw new TranscriptionGatewayError("transcription_response_invalid");
    for (const phrase of result.phrases) {
      if (!phrase || typeof phrase.text !== "string") throw new TranscriptionGatewayError("transcription_response_invalid");
    }
    return { status: "succeeded", result, resultSha256: value.resultSha256 };
  }

  async submit(request: TranscriptionRequest, signal?: AbortSignal, beforeUpload?: () => Promise<void>): Promise<TranscriptionResponse> {
    const provider = { "X-Transcription-Provider": request.provider };
    // Consent and entitlement for the selected provider are confirmed before audio leaves the workspace.
    const admission = await this.send(request.jobId, "POST", "/admission", signal, undefined, provider);
    if (admission.status !== "admitted" || admission.balanceUnit !== "microcredits") throw new TranscriptionGatewayError("transcription_response_invalid");
    signal?.throwIfAborted();
    return this.reply(await this.send(request.jobId, "PUT", "", signal, request.bytes, {
      ...provider, "Content-Type": request.mediaType, "X-Content-SHA256": request.sha256, "X-Recording-Id": request.recordingId,
      "X-Audio-Duration-Ms": String(request.durationMs), ...(request.language ? { "X-Transcription-Language": request.language } : {}),
    }, false, beforeUpload));
  }

  /** Recovers a result the gateway still retains, without sending audio again. */
  async poll(jobId: string, signal?: AbortSignal): Promise<TranscriptionResponse> {
    return this.reply(await this.send(jobId, "GET", "", signal));
  }

  async acknowledge(jobId: string, resultSha256: string, signal?: AbortSignal): Promise<{ status: "acknowledged" }> {
    const value = await this.send(jobId, "POST", "/ack", signal, JSON.stringify({ resultSha256 }), { "Content-Type": "application/json" });
    if (value.status !== "acknowledged") throw new TranscriptionGatewayError("transcription_response_invalid");
    return { status: "acknowledged" };
  }
}
