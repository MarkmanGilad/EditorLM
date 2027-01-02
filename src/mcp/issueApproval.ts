import { isReportLanguage, issueMessages, reportQuestion, type ReportLanguage } from "../shared/issueMessages.js";
import { randomUUID } from "node:crypto";
import { issueQuestion, type IssueConfirm, type IssueConsent } from "../shared/issueReport.js";

/** Only a response from the host to our fresh server request can authorize a
 * send. The tool input schema contains no authorization field. */
export class IssueApproval {
  private nativeMcp = false;
  private pending?: { id: string; finish: (value: IssueConsent) => void };

  constructor(private readonly send: (request: unknown) => void, private readonly fallback: IssueConfirm) {}

  initialize(params: unknown): void {
    const elicitation = (params as { capabilities?: { elicitation?: Record<string, unknown> } } | null)?.capabilities?.elicitation;
    this.nativeMcp = !!elicitation && typeof elicitation === "object" && !Array.isArray(elicitation)
      && (Object.keys(elicitation).length === 0 || !!elicitation.form);
  }

  respond(message: { id?: unknown; result?: unknown; error?: unknown }): void {
    if (!this.pending || this.pending.id !== message.id) return;
    const value = message.result as { action?: unknown; content?: { send?: unknown } } | undefined;
    this.pending.finish(message.error ? "unavailable" :
      value?.action === "accept" && value.content?.send === true ? "accept" : "decline");
  }

  cancel() { this.pending?.finish("decline"); }

  async request(summary: string, language?: ReportLanguage): Promise<IssueConsent> {
    if (summary !== issueQuestion.en && summary !== issueQuestion.he) return "unavailable";
    const locale = language === undefined ? (summary === issueQuestion.he ? "he" : "en") : language;
    if (!isReportLanguage(locale) || (locale === "he") !== (summary === issueQuestion.he)) return "unavailable";
    if (!this.nativeMcp) return this.fallback(summary);
    if (this.pending) return "unavailable";
    const id = `support-${randomUUID()}`;
    return new Promise<IssueConsent>((resolve) => {
      const timer = setTimeout(() => this.cancel(), 90_000);
      const finish = (decision: IssueConsent) => { clearTimeout(timer); this.pending = undefined; resolve(decision); };
      this.pending = { id, finish };
      this.send({ jsonrpc: "2.0", id, method: "elicitation/create", params: {
        message: reportQuestion[locale],
        requestedSchema: { type: "object", properties: { send: { type: "boolean",
          title: issueMessages.send[locale], default: false } }, required: ["send"] },
      } });
    });
  }
}
