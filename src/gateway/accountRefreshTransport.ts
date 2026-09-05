import { boundedJson, transportOptions } from "./transportPolicy.js";

/** Keep the same deadline through headers and body while the refresh lock is held. */
export async function accountRefreshResponse(url: string, headers: Record<string, string>, body: string,
  timeoutMs: number, fetchImplementation: typeof fetch = fetch): Promise<{ response: Response; values: unknown }> {
  const options = transportOptions(timeoutMs);
  try {
    const response = await fetchImplementation(url, { method: "POST", ...options, headers, body });
    const values = await boundedJson(response).catch(error => {
      if (options.signal?.aborted || response.ok) throw error;
      return {};
    });
    return { response, values };
  } catch (error) {
    if (options.signal?.aborted || error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
      throw new Error("editorlm_account_refresh_timeout");
    }
    throw error;
  }
}
