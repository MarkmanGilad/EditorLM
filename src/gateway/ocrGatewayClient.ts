import { boundedJson } from "./transportPolicy.js";
import { ocrServiceOrigin } from "./serviceDeployment.js";
import type { EditorLmGatewaySessionProvider } from "./embeddingGatewayClient.js";

export const azureOcrLocales = ["en","he","fr","ar","ru","es","de","it","pt","uk","pl","nl","tr","el","hi","ja","ko","zh-Hans","zh-Hant"] as const;
export class OcrGatewayError extends Error {
  constructor(readonly code: string, readonly retryable = false, readonly retryAfterMs = 0,
    readonly httpStatus?: number) { super(code); }
}
export interface OcrReply { status: "admitted" | "running" | "succeeded" | "acknowledged"; resultJson?: string; resultSha256?: string; }
export interface OcrGateway {
  submit(id: string, data: Buffer, sha: string, pages: number, contentType: string, signal: AbortSignal, locale?: string): Promise<OcrReply>;
  poll(id: string, signal: AbortSignal): Promise<OcrReply>;
  acknowledge(id: string, sha: string, signal: AbortSignal): Promise<OcrReply>;
}

/** A product-owned origin only: no workspace URL settings or provider secrets. */
export class OcrGatewayClient implements OcrGateway {
  constructor(private readonly session: EditorLmGatewaySessionProvider, private readonly transport: typeof fetch = fetch) {}
  private async send(id: string, method: string, suffix: string, signal: AbortSignal,
    body?: Buffer | string, headers: Record<string, string> = {}, refreshed = false): Promise<OcrReply> {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new OcrGatewayError("azure_ocr_request_invalid");
    let origin: string;
    try {
      // Injected transports are synthetic test capabilities. Production never
      // sends an account token to an old default or a workspace-selected URL.
      origin = this.transport === fetch ? ocrServiceOrigin() : "https://ocr-test.invalid";
    } catch { throw new OcrGatewayError("azure_ocr_configuration_invalid"); }
    let response: Response;
    try {
      response = await this.transport(`${origin}/v1/jobs/${id}${suffix}`, {
        method, body, headers: { ...headers, Authorization: `Bearer ${await this.session.getActiveAccessToken(refreshed)}` },
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      });
    } catch (error) {
      signal.throwIfAborted();
      throw new OcrGatewayError("azure_ocr_unavailable", true);
    }
    if (response.status === 401 && !refreshed) {
      await response.body?.cancel();
      return this.send(id, method, suffix, signal, body, headers, true);
    }
    const invalidReply = () => new OcrGatewayError("azure_ocr_response_invalid",
      response.status >= 500 || (response.ok && method !== "PUT"), 0, response.status);
    const value = await boundedJson(response, 128 * 1024 * 1024).catch(error => {
      signal.throwIfAborted();
      if (error instanceof Error && error.message === "editorlm_response_too_large") throw new OcrGatewayError("azure_ocr_response_invalid");
      // Headers may arrive before a connection drops. Polls and ACKs are
      // idempotent, so their saved journal step can be retried as-is.
      throw invalidReply();
    });
    if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidReply();
    const reply = value as Record<string, unknown>;
    if (!response.ok) {
      const allowed = ["azure_ocr_consent_required", "azure_ocr_allowance_required", "azure_ocr_submission_unknown",
        "azure_ocr_result_expired", "azure_ocr_unavailable", "azure_ocr_provider_failed", "azure_ocr_request_invalid", "azure_ocr_request_not_found"];
      const code = typeof reply.code === "string" && allowed.includes(reply.code) ? reply.code : "azure_ocr_unavailable";
      const seconds = Number(response.headers.get("retry-after"));
      throw new OcrGatewayError(code, response.status === 429 || response.status >= 500,
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600)*1000 : 0, response.status);
    }
    // An ACK may reach the server even if the response never reached the
    // client. A completed provider deletion cannot be fixed by another PUT.
    if (method === "GET" && reply.status === "acknowledged") throw new OcrGatewayError("azure_ocr_result_missing");
    const allowedStatuses = suffix === "/admission" ? ["admitted"]
      : suffix === "/ack" ? ["acknowledged"] : ["running", "succeeded"];
    if (typeof reply.status !== "string" || !allowedStatuses.includes(reply.status)) throw invalidReply();
    if (reply.status === "succeeded" && (typeof reply.resultJson !== "string" || typeof reply.resultSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(reply.resultSha256))) throw invalidReply();
    return reply as unknown as OcrReply;
  }
  async submit(id: string, data: Buffer, sha: string, pages: number, contentType: string, signal: AbortSignal, locale?: string): Promise<OcrReply> {
    if (locale !== undefined && !(azureOcrLocales as readonly string[]).includes(locale)) throw new OcrGatewayError("azure_ocr_language_unsupported");
    let uploading = false;
    try {
      // Confirm the current consent and entitlement before sending document bytes.
      const admission = await this.send(id, "POST", "/admission", signal);
      if (admission.status !== "admitted") throw new OcrGatewayError("azure_ocr_response_invalid");
      uploading = true;
      return await this.send(id, "PUT", "", signal, data, { "Content-Type": contentType, "X-Content-SHA256": sha, "X-OCR-Pages": String(pages), ...(locale ? {"X-OCR-Locale":locale} : {}) });
    } catch (error) {
      // Both admission checks refuse another upload after dispatch, even if the
      // first PUT reply was lost. Only an owner-scoped GET can confirm the job.
      if (!(error instanceof OcrGatewayError)) throw error;
      const refusedRepeat = error.httpStatus === 403 && error.code === "azure_ocr_request_invalid";
      const lostReceipt = uploading && error.code === "azure_ocr_response_invalid"
        && error.httpStatus !== undefined && error.httpStatus >= 200 && error.httpStatus < 300;
      if (!refusedRepeat && !lostReceipt) throw error;
      signal.throwIfAborted();
      try {
        const existing = await this.poll(id, signal);
        if (existing.status === "running" || existing.status === "succeeded") return existing;
      } catch (lookup) {
        if (!(lookup instanceof OcrGatewayError) || lookup.code !== "azure_ocr_request_not_found") throw lookup;
      }
      throw error;
    }
  }
  poll(id: string, signal: AbortSignal): Promise<OcrReply> { return this.send(id, "GET", "", signal); }
  acknowledge(id: string, sha: string, signal: AbortSignal): Promise<OcrReply> {
    return this.send(id, "POST", "/ack", signal, JSON.stringify({ resultSha256: sha }), { "Content-Type": "application/json" });
  }
}
