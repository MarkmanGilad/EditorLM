import { boundedJson } from "./transportPolicy.js";
import { ManagedServiceUnavailableError, type ManagedReadOperation } from "./managedReadDeadline.js";
export { ManagedServiceUnavailableError, type ManagedReadOperation } from "./managedReadDeadline.js";

export function managedServiceOutageMessage(operation: ManagedReadOperation, locale: string): string {
  if (locale === "he") {
    return `${operation === "schedule" ? "החיפוש בלוח הליקויים אינו זמין כרגע." : "טעינת ההנחיות המנוהלות אינה זמינה כרגע."}\n`
      + "הפרויקט, הקבצים והאינדקס המקומי לא השתנו. הבקשה הזו לא ניצלה טוקנים ולא חויבה.\n"
      + "נסו שוב בעוד מספר דקות.";
  }
  return `${operation === "schedule" ? "Impairment-schedule lookup is temporarily unavailable." : "Managed guidance is temporarily unavailable."}\n`
    + "Your project, documents and local index are unchanged. This request used no tokens and incurred no charge.\n"
    + "Try again in a few minutes.";
}

/** Do not retain transport exceptions, response bodies, tokens or URLs in errors. */
export async function managedContentFetch(fetcher: typeof fetch, input: string | URL, init: RequestInit,
  operation: ManagedReadOperation): Promise<Response> {
  let response: Response;
  try { response = await fetcher(input, init); }
  catch { throw new ManagedServiceUnavailableError(operation); }
  if (response.status >= 500 || response.status === 408) {
    await response.body?.cancel().catch(() => {});
    throw new ManagedServiceUnavailableError(operation);
  }
  return response;
}

export async function managedContentJson(response: Response, operation: ManagedReadOperation, limit?: number): Promise<unknown> {
  try { return await boundedJson(response, limit); }
  catch (error) {
    // Preserve response validation and authorization errors. A failed response-body
    // stream on a successful read is an outage, not permission to use partial data.
    if (!response.ok || error instanceof SyntaxError
      || error instanceof Error && ["editorlm_response_invalid", "editorlm_response_too_large"].includes(error.message)) throw error;
    throw new ManagedServiceUnavailableError(operation);
  }
}
