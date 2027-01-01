import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { accountWebOrigin, serviceDeployment } from "../gateway/serviceDeployment.js";
import { boundedJson, transportOptions } from "../gateway/transportPolicy.js";

/** Destinations are supplied by the installed application, never by a tool argument. */
export function approvedSupportOrigin(value: string): string | undefined {
  return ["https://test-account.editorlm.com", "https://account.editorlm.com", "https://editorlm.com"].includes(value) ? value : undefined;
}

export function supportOrigin(): string | undefined {
  try {
    // The retained MCP runtime is not located under extension/out/src.
    if (existsSync(join(__dirname, "..", "complete"))) {
      return approvedSupportOrigin(readFileSync(join(__dirname, "..", "support-origin"), "utf8"));
    }
    if (serviceDeployment().name === "credits-new-azure") return approvedSupportOrigin(accountWebOrigin());
  } catch { /* An incomplete installation cannot select a destination. */ }
  return undefined;
}
const draftLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const issueQuestion = {
  he: "לשלוח דוח על התקלה? הדוח מכיל מידע טכני בלבד, בלי פרטים אישיים או תוכן מהמסמכים ומהשיחה.",
  en: "Send a report about this problem? It contains technical information only, without personal details or content from documents or chats.",
} as const;

// The wire contract still requires a title and description. Every outgoing
// phrase is product-owned, even when an older client has cached the text schema.
const issueActions = Object.freeze({
  startup: "Starting EditorLM",
  sign_in: "Signing in",
  update: "Updating EditorLM",
  agent_setup: "Preparing an assistant",
  project_setup: "Setting up a project",
  open: "Opening a file",
  read: "Reading a file",
  write: "Writing a file",
  download: "Downloading a component",
  account: "Accessing the account service",
  office: "Using an Office document",
  save: "Saving a file",
  preview: "Displaying a preview",
  source_registration: "Registering a source",
  conversion: "Converting a source",
  ocr: "Recognizing text",
  indexing: "Indexing a source",
  search: "Searching sources",
  editing: "Editing a document",
  other: "Using EditorLM",
});
export const issueCategories = Object.freeze(Object.keys(issueActions));
export const issueErrorCodes = Object.freeze([
  "EPERM", "EACCES", "EBUSY", "ENOENT", "ENOSPC", "ETIMEDOUT", "ECONNRESET",
  "source_file_access_failed", "source_registration_failed", "source_registry_failed", "source_processing_failed",
  "source_index_failed", "source_ocr_failed", "source_office_failed", "source_office_unreadable",
  "source_pdf_failed", "source_text_failed", "source_email_failed", "source_review_failed", "source_other_failed",
  "ocr_failed", "ocr_runtime_unavailable", "azure_ocr_provider_failed", "azure_ocr_unavailable", "embedding_unavailable",
  "account_unavailable", "account_service_unavailable", "editorlm_account_unavailable",
  "editorlm_account_refresh_timeout", "editorlm_account_session_timeout", "office_automation_failed", "office_unavailable",
  "agent_download_timeout", "agent_write_denied", "desktop_agent_install_failed", "desktop_agent_install_timeout",
  "desktop_agent_panel_unavailable", "capability_download_failed", "capability_download_write_failed",
  "transfer_download_failed", "update_failed", "update_window_failed", "update_window_unavailable", "update_windows_timeout",
]);

export interface IssueReportInput {
  category: string;
  errorCode?: string;
  language?: string;
}

export interface IssueReportEnvironment {
  appVersion: string;
  agentHost: string;
  osFamily: "windows" | "macos" | "linux" | "unknown";
  osVersion: string;
  arch: string;
}

interface IssueReportDraft {
  state: "draft" | "retry" | "reauthorize";
  reportId: string;
  language: keyof typeof issueQuestion;
  createdAt: number;
  body: string;
  contentSha256: string;
}

// Retained runtime entry point. Free text cannot be made safe by redaction.
export function redactIssueText(value: string): string {
  return issueErrorCodes.find(code => code === value) ?? "";
}

function technical(value: string | undefined, pattern: RegExp): string {
  return typeof value === "string" && value.length <= 20 && pattern.test(value) ? value : "unknown";
}

function technicalEnvironment(env: IssueReportEnvironment): IssueReportEnvironment {
  return {
    appVersion: technical(env.appVersion, /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/),
    agentHost: technical(env.agentHost, /^(codex|claude-code|github-copilot|claude|copilot)$/),
    osFamily: technical(env.osFamily, /^(windows|macos|linux)$/) as IssueReportEnvironment["osFamily"],
    osVersion: technical(env.osVersion, /^[0-9]{1,6}(?:\.[0-9]{1,6}){0,2}$/),
    arch: technical(env.arch, /^(x64|arm64|ia32|arm|ppc64|s390x|riscv64|loong64|mips|mipsel)$/),
  };
}

export function issueReportEnvironment(appVersion: string, agentHost: string, platform: string = process.platform): IssueReportEnvironment {
  const osFamily = platform === "win32" ? "windows" : platform === "darwin" ? "macos" : platform === "linux" ? "linux" : "unknown";
  let osVersion = "unknown";
  try {
    if (osFamily === "macos") {
      osVersion = execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8", timeout: 2000, windowsHide: true }).trim();
    } else if (osFamily !== "unknown") {
      osVersion = os.release();
    }
  } catch { osVersion = "unknown"; }
  return technicalEnvironment({
    appVersion, agentHost, osFamily, arch: process.arch,
    // Retain the numeric kernel version without build labels or hostnames.
    osVersion: osVersion.match(/^[0-9]{1,6}(?:\.[0-9]{1,6}){0,2}(?![0-9])/)?.[0] ?? "unknown",
  });
}

export function buildIssueReport(input: IssueReportInput, environment: IssueReportEnvironment): Record<string, string> {
  if (!input || !Object.hasOwn(input, "category") || !issueCategories.includes(input.category)
      || Object.keys(input).some(key => !["category", "errorCode", "language"].includes(key))
      || (input.language !== undefined && !["he", "en"].includes(input.language))) {
    throw failure("invalid_tool_request");
  }
  const action = issueActions[input.category as keyof typeof issueActions];
  const code = input.errorCode === undefined ? "" : redactIssueText(input.errorCode);
  if (input.errorCode !== undefined && !code) throw failure("invalid_tool_request");
  return {
    title: action + " failed",
    description: "EditorLM could not complete the operation.",
    failedAction: action,
    ...(code ? { errorCode: code } : {}),
    ...technicalEnvironment(environment),
  };
}

function digest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

export type IssueReply =
  | { status: "details"; payload: { attemptId: string; channel: "agent"; report: Record<string, string> }; notice: string }
  | { status: "not_sent"; reason: string; message?: string }
  | { status: "cancelled"; previouslyAttempted?: boolean }
  | { status: "unconfirmed"; requiresApproval: boolean; retry: string }
  | { status: "received"; supportNumber: string; delivery: "pending" | "delivered" };
export type IssueConsent = "accept" | "decline" | "unavailable";
export type IssueFetch = (url: string, init: RequestInit) => Promise<Response>;
export type IssueConfirm = (summary: string) => Promise<IssueConsent>;

const failure = (code: string) => Object.assign(new Error(code), { code });

/** One session per registered MCP host and workspace. Nothing is written to the project,
 * synced storage or logs. Only an approved transfer may send the prepared bytes. */
export class IssueReports {
  private readonly drafts = new Map<string, IssueReportDraft>();
  private busy = false;
  private sweepTimer?: NodeJS.Timeout;
  constructor(
    private readonly environment: IssueReportEnvironment,
    private readonly confirm: IssueConfirm,
    private readonly send: IssueFetch = (url, init) => fetch(url, init),
    private readonly clock: () => number = Date.now,
    private readonly origin = supportOrigin(),
  ) {}

  private sweep() {
    const now = this.clock();
    for (const [key, value] of this.drafts) {
      if (value.createdAt > now || now - value.createdAt >= draftLifetimeMs) this.drafts.delete(key);
    }
  }

  private scheduleSweep() {
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    const first = this.drafts.values().next().value;
    this.sweepTimer = first ? setTimeout(() => {
      this.sweep();
      this.scheduleSweep();
    }, Math.max(1, first.createdAt + draftLifetimeMs - this.clock())).unref() : undefined;
  }

  clear() {
    this.drafts.clear();
    this.scheduleSweep();
  }

  prepare(input: IssueReportInput) {
    this.sweep();
    if (this.drafts.size >= 12) throw failure("issue_report_limit");
    const report = buildIssueReport(input, this.environment);
    const body = JSON.stringify({ attemptId: randomBytes(32).toString("hex"), channel: "agent", report });
    const draft: IssueReportDraft = { reportId: randomBytes(16).toString("hex"), language: input.language === "he" ? "he" : "en",
      createdAt: this.clock(), body, contentSha256: digest(body), state: "draft" };
    this.drafts.set(draft.reportId, draft);
    this.scheduleSweep();
    return { status: "draft", report_id: draft.reportId, content_sha256: draft.contentSha256, summary: issueQuestion[draft.language],
      approval: "Nothing sent. Ask only once. Use show_details=true only on request. Submit for separate native approval only if the user wants to report. Cancel on refusal." };
  }

  async submit(id: string, sha: string, cancel = false, signal?: AbortSignal, showDetails = false): Promise<IssueReply> {
    this.sweep();
    const draft = this.drafts.get(id);
    if (!draft) throw failure("issue_report_not_found");
    if (draft.contentSha256 !== sha || digest(draft.body) !== sha) throw failure("issue_report_changed");
    if (this.busy) throw failure("issue_report_busy");
    if (typeof cancel !== "boolean" || typeof showDetails !== "boolean" || (showDetails && cancel)) throw failure("invalid_tool_request");
    if (cancel) {
      this.drafts.delete(id);
      this.scheduleSweep();
      return { status: "cancelled", previouslyAttempted: draft.state !== "draft" };
    }
    if (signal?.aborted) {
      this.drafts.delete(id);
      this.scheduleSweep();
      return { status: "cancelled" };
    }
    if (showDetails) return {
      status: "details", payload: JSON.parse(draft.body),
      notice: draft.language === "he"
        ? "הצגת הפרטים אינה שולחת דבר. מזהה הניסיון אקראי לדוח הזה בלבד ומונע כפילויות. הוא אינו מזהה משתמש."
        : "Viewing details sends nothing. The random attempt ID prevents duplicates for this report only. It does not identify a user.",
    };
    if (!this.origin || !approvedSupportOrigin(this.origin)) return { status: "not_sent", reason: "service_unconfigured" };
    this.busy = true;
    try {
      if (draft.state !== "retry") {
        const decision = await this.confirm(issueQuestion[draft.language]).catch((error: unknown) =>
          (error as { code?: string } | null)?.code === "workspace_trust_required" ? "workspace_trust_required" : "unavailable");
        if (decision !== "accept" || signal?.aborted) this.drafts.delete(id);
        if (signal?.aborted) return { status: "cancelled" };
        if (decision === "workspace_trust_required") return {
          status: "not_sent", reason: decision,
          message: draft.language === "he"
            ? "הדוח לא נשלח. התיקייה פתוחה במצב מוגבל ולכן לא ניתן להציג אישור שליחה."
            : "Report not sent. Restricted Mode blocks the approval dialog.",
        };
        if (decision === "unavailable") return { status: "not_sent", reason: "approval_unavailable" };
        if (decision !== "accept") return { status: "cancelled" };
      }
      this.sweep();
      if (signal?.aborted) { this.drafts.delete(id); return { status: "cancelled" }; }
      if (this.drafts.get(id) !== draft) throw failure("issue_report_not_found");
      // A timeout is ambiguous. Retry only this same immutable attempt.
      const uncertain = (): IssueReply => {
        // Keep the same attempt key if the service received both requests but
        // neither receipt arrived. Only the first ambiguity permits one retry
        // without another local approval. Nothing automatically resends.
        const requiresApproval = draft.state !== "draft";
        draft.state = requiresApproval ? "reauthorize" : "retry";
        return { status: "unconfirmed", requiresApproval, retry: requiresApproval
          ? "Stop. If the user asks to try again, use the SAME report_id and content_sha256 with fresh approval. Do not create a duplicate."
          : "One retry is possible with the SAME report_id and content_sha256. Do not prepare another report." };
      };
      let response: Response;
      try {
        response = await this.send(`${this.origin}/api/support/reports`, {
          ...transportOptions(20_000), method: "POST", credentials: "omit",
          headers: { "cache-control": "no-store", "content-type": "application/json", accept: "application/json" },
          body: draft.body,
        });
      } catch { return uncertain(); }
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        // A definite rejection closes even a previously ambiguous attempt.
        this.drafts.delete(id);
        await response.body?.cancel().catch(() => {});
        const reason = response.status === 429 ? "rate_limited" : response.status === 404 ? "service_unavailable" : "report_rejected";
        return { status: "not_sent", reason };
      }
      try {
        const body = await boundedJson(response, 4096) as Record<string, unknown>;
        if ((response.status === 200 || response.status === 201) && body?.status === "received"
          && typeof body.supportNumber === "string" && /^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(body.supportNumber)) {
          this.drafts.delete(id);
          return { status: "received", supportNumber: body.supportNumber, delivery: body.delivery === "delivered" ? "delivered" : "pending" };
        }
      } catch { /* Malformed and oversized replies cannot confirm delivery. */ }
      return uncertain();
    } finally { this.busy = false; this.scheduleSweep(); }
  }
}
