import { boundedJson } from "./transportPolicy.js";
import type { EditorLmGatewaySessionProvider } from "./embeddingGatewayClient.js";

export const azureOcrLocales = ["en","he","fr","ar","ru","es","de","it","pt","uk","pl","nl","tr","el","hi","ja","ko","zh-Hans","zh-Hant"] as const;
export const ocrGatewayOrigin = "https://cloud.editorlm.com/editorlm-ocr";
export class OcrGatewayError extends Error {
  constructor(readonly code: string, readonly retryable = false, readonly retryAfterMs = 0) { super(code); }
}
export interface OcrReply { status: "admitted" | "running" | "succeeded" | "acknowledged"; resultJson?: string; resultSha256?: string; }
export interface OcrGateway {
  submit(id: string, data: Buffer, sha: string, pages: number, contentType: string, signal: AbortSignal, locale?: string): Promise<OcrReply>;
  poll(id: string, signal: AbortSignal): Promise<OcrReply>;
  acknowledge(id: string, sha: string, signal: AbortSignal): Promise<OcrReply>;
}

/** A product-owned origin only: no workspace URL settings or provider secrets. */
export class OcrGatewayClient implements OcrGateway {
  private consentPrompt?: { token: string; result: Promise<void> };
  constructor(private readonly session: EditorLmGatewaySessionProvider, private readonly transport: typeof fetch = fetch,
    private readonly requestTrialConsent?: () => Promise<boolean>) {}
  private async consentToTrial(signal: AbortSignal): Promise<void> {
    if (!this.requestTrialConsent) throw new OcrGatewayError("azure_ocr_consent_required");
    // Consent is bound to the session that saw the prompt, even if sign-in changes.
    const token = await this.session.getActiveAccessToken();
    const statusResponse = await this.transport(`${ocrGatewayOrigin}/v1/trial/status`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal,
    });
    const status = await boundedJson(statusResponse, 8192) as Record<string, unknown>;
    if (!statusResponse.ok) throw new OcrGatewayError("azure_ocr_unavailable", statusResponse.status >= 500);
    if (status.consentVersion === "ocr-tokens-50-2026-10-11") {
      // The activation form owns token-price/provider consent. Never replace it
      // with the obsolete uncharged-trial popup or silently accept on its behalf.
      if (status.consented !== true || status.tokensPerPage !== 50) throw new OcrGatewayError("azure_ocr_consent_required");
      if (await this.session.getActiveAccessToken() !== token) throw new OcrGatewayError("azure_ocr_consent_required");
      return;
    }
    if (status.consentVersion !== "ocr-trial-2026-10-10" || !this.requestTrialConsent) throw new OcrGatewayError("azure_ocr_consent_required");
    let prompt = this.consentPrompt;
    if (!prompt || prompt.token !== token) {
      const result = (async () => {
        if (!await this.requestTrialConsent!()) throw new OcrGatewayError("azure_ocr_consent_required");
        let response: Response;
        try {
          response = await this.transport(`${ocrGatewayOrigin}/v1/trial/consent`, {
            method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ version: "ocr-trial-2026-10-10" }), redirect: "error",
            signal: AbortSignal.timeout(30_000),
          });
        } catch { throw new OcrGatewayError("azure_ocr_unavailable", true); }
        const value = await boundedJson(response, 8192).catch(() => { throw new OcrGatewayError("azure_ocr_response_invalid"); }) as Record<string, unknown>;
        if (!response.ok || value.consented !== true || value.consentVersion !== "ocr-trial-2026-10-10") {
          throw new OcrGatewayError("azure_ocr_consent_required");
        }
      })();
      prompt = { token, result };
      this.consentPrompt = prompt;
    }
    try { await prompt.result; }
    finally { if (this.consentPrompt === prompt) this.consentPrompt = undefined; }
    signal.throwIfAborted();
    if (await this.session.getActiveAccessToken() !== token) throw new OcrGatewayError("azure_ocr_consent_required");
  }
  private async send(id: string, method: string, suffix: string, signal: AbortSignal,
    body?: Buffer | string, headers: Record<string, string> = {}, refreshed = false): Promise<OcrReply> {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new OcrGatewayError("azure_ocr_request_invalid");
    let response: Response;
    try {
      response = await this.transport(`${ocrGatewayOrigin}/v1/jobs/${id}${suffix}`, {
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
    const value = await boundedJson(response, 128 * 1024 * 1024).catch(() => {
      throw new OcrGatewayError("azure_ocr_response_invalid", response.status >= 500);
    }) as Record<string, unknown>;
    if (!response.ok) {
      const allowed = ["azure_ocr_consent_required", "azure_ocr_allowance_required", "azure_ocr_submission_unknown",
        "azure_ocr_result_expired", "azure_ocr_unavailable", "azure_ocr_provider_failed", "azure_ocr_request_invalid"];
      const code = typeof value.code === "string" && allowed.includes(value.code) ? value.code : "azure_ocr_unavailable";
      const seconds = Number(response.headers.get("retry-after"));
      throw new OcrGatewayError(code, response.status === 429 || response.status >= 500,
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600)*1000 : 0);
    }
    if (!["admitted", "running", "succeeded", "acknowledged"].includes(String(value.status))) throw new OcrGatewayError("azure_ocr_response_invalid");
    if (value.status === "succeeded" && (typeof value.resultJson !== "string" || typeof value.resultSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(value.resultSha256))) throw new OcrGatewayError("azure_ocr_response_invalid");
    return value as unknown as OcrReply;
  }
  async submit(id: string, data: Buffer, sha: string, pages: number, contentType: string, signal: AbortSignal, locale?: string): Promise<OcrReply> {
    if (locale !== undefined && !(azureOcrLocales as readonly string[]).includes(locale)) throw new OcrGatewayError("azure_ocr_language_unsupported");
    // Confirm the current consent and entitlement before sending document bytes.
    let admission: OcrReply;
    try { admission = await this.send(id, "POST", "/admission", signal); }
    catch (error) {
      if (!(error instanceof OcrGatewayError) || error.code !== "azure_ocr_consent_required") throw error;
      await this.consentToTrial(signal);
      admission = await this.send(id, "POST", "/admission", signal);
    }
    if (admission.status !== "admitted") throw new OcrGatewayError("azure_ocr_response_invalid");
    return this.send(id, "PUT", "", signal, data, { "Content-Type": contentType, "X-Content-SHA256": sha, "X-OCR-Pages": String(pages), ...(locale ? {"X-OCR-Locale":locale} : {}) });
  }
  poll(id: string, signal: AbortSignal): Promise<OcrReply> { return this.send(id, "GET", "", signal); }
  acknowledge(id: string, sha: string, signal: AbortSignal): Promise<OcrReply> {
    return this.send(id, "POST", "/ack", signal, JSON.stringify({ resultSha256: sha }), { "Content-Type": "application/json" });
  }
}
