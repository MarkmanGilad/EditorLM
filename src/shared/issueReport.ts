/** User-approved EditorLM issue reports from the agent.
 *
 * prepareIssueReport builds a closed, redacted draft without network access.
 * submitIssueReport sends one prepared draft directly to the EditorLM account
 * service, independent of the extension bridge, source tools or the index.
 * No project file, source text, log or path is read for a report. */
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const issueReportOrigin = "https://app.editorlm.com";
export const issueReportFormUrl = `${issueReportOrigin}/support/report`;
const draftLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const limits = { title: 140, description: 4000, failedAction: 120, errorCode: 80, errorMessage: 1000, steps: 2000 } as const;

export interface IssueReportInput {
  title: string;
  description: string;
  failedAction?: string;
  errorCode?: string;
  errorMessage?: string;
  steps?: string;
}

export interface IssueReportEnvironment {
  appVersion: string;
  agentHost: string;
  osFamily: "windows" | "macos" | "linux" | "unknown";
  osVersion: string;
  arch: string;
}

interface IssueReportDraft {
  schemaVersion: 1;
  reportId: string;
  attemptId: string;
  createdAt: number;
  report: Record<string, string>;
  contentSha256: string;
}

const redactions: [RegExp, string][] = [
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [secret]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[secret]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,})/g, "[secret]"],
  [/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|pwd|authorization|cookie|set-cookie)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[secret]"],
  // Paths may contain spaces: redact to the end of the line or a quote.
  [/(?<![A-Za-z0-9_])file:\/{2,3}[^\n"'<>]+/gi, "[path]"],
  [/\\\\[^\\\s"'<>]+\\[^\n"'<>]*/g, "[path]"],
  [/(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\n"'<>|]*/g, "[path]"],
  [/(?<![A-Za-z0-9_.])~[\\/][^\n"'<>]*/g, "[path]"],
  [/(?<![A-Za-z0-9_:/.])\/(?:Users|home|private|var|tmp|mnt|Volumes|root|opt|etc|sessions)\/[^\n"'<>]*/g, "[path]"],
  [/(?<![A-Za-z0-9_:/.-])(?:\.editorlm|sources|work|law)[\\/][^\n"'<>]*/g, "[path]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\b[a-fA-F0-9]{32,}\b/g, "[hex]"],
  [/(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/=_-])/g, "[secret]"],
];

/** Remove common personal or secret material. A best effort for free text, not a guarantee. */
export function redactIssueText(value: string): string {
  let text = value.normalize("NFC").replace(/\r\n?/g, "\n");
  text = Array.from(text).filter(ch => ch === "\n" || ch === "\t" || !/\p{C}/u.test(ch)).join("");
  for (const [pattern, replacement] of redactions) text = text.replace(pattern, replacement);
  return text.trim();
}

function freeText(value: unknown, name: keyof typeof limits, required: boolean): string {
  if (value === undefined || value === null) {
    if (required) throw Object.assign(new Error(`${name} is required.`), { code: "invalid_tool_request" });
    return "";
  }
  if (typeof value !== "string") throw Object.assign(new Error(`${name} must be text.`), { code: "invalid_tool_request" });
  const text = redactIssueText(value).slice(0, limits[name]);
  if (required && !text) throw Object.assign(new Error(`${name} is required.`), { code: "invalid_tool_request" });
  return text;
}

function technical(value: string | undefined, pattern: RegExp, maximum: number): string {
  const text = (value ?? "").trim();
  return text && text.length <= maximum && pattern.test(text) ? text : "unknown";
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
  return {
    appVersion: technical(appVersion, /^[0-9A-Za-z.+_-]+$/, 40),
    agentHost: technical(agentHost, /^[a-z0-9_-]+$/, 40),
    osFamily,
    osVersion: technical(osVersion, /^[0-9A-Za-z .()_+-]+$/, 80),
    arch: technical(process.arch, /^[a-z0-9_]+$/, 20),
  };
}

export function buildIssueReport(input: IssueReportInput, environment: IssueReportEnvironment): Record<string, string> {
  const report: Record<string, string> = {
    title: freeText(input.title, "title", true).replace(/\s+/g, " "),
    description: freeText(input.description, "description", true),
    failedAction: freeText(input.failedAction, "failedAction", false),
    errorCode: "",
    errorMessage: freeText(input.errorMessage, "errorMessage", false),
    steps: freeText(input.steps, "steps", false),
    ...environment,
  };
  const code = (input.errorCode ?? "").trim();
  if (code) {
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(code)) throw Object.assign(new Error("error_code accepts letters, digits and _ . : - only."), { code: "invalid_tool_request" });
    report.errorCode = code;
  }
  for (const key of Object.keys(report)) if (report[key] === "") delete report[key];
  return report;
}

function digest(report: Record<string, string>): string {
  const ordered = Object.fromEntries(Object.keys(report).sort().map(key => [key, report[key]]));
  return createHash("sha256").update(JSON.stringify(ordered), "utf8").digest("hex");
}

/** Drafts live under the project's internal temp folder when one exists. */
export function issueDraftDirectory(projectRoot: string): string {
  const editorlm = path.join(projectRoot, ".editorlm");
  try {
    if (fs.statSync(editorlm).isDirectory()) return path.join(editorlm, "tmp", "support");
  } catch { /* Uninitialized or unavailable project: use the user's temp folder. */ }
  return path.join(os.tmpdir(), "editorlm-support");
}

function draftPath(directory: string, reportId: string): string {
  if (!/^[a-f0-9]{32}$/.test(reportId)) throw Object.assign(new Error("Unknown report_id. Prepare the report again."), { code: "issue_report_not_found" });
  return path.join(directory, `${reportId}.json`);
}

function removeExpiredDrafts(directory: string, now: number): void {
  let names: string[];
  try { names = fs.readdirSync(directory); } catch { return; }
  for (const name of names) {
    if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
    const file = path.join(directory, name);
    try { if (now - fs.statSync(file).mtimeMs > draftLifetimeMs) fs.rmSync(file, { force: true }); } catch { /* best effort */ }
  }
}

export interface PreparedIssueReport {
  reportId: string;
  contentSha256: string;
  summary: { title: string; failedAction?: string; errorCode?: string };
  approval: string;
}

export function prepareIssueReport(projectRoot: string, input: IssueReportInput, environment: IssueReportEnvironment, now = Date.now()): PreparedIssueReport {
  const report = buildIssueReport(input, environment);
  const directory = issueDraftDirectory(projectRoot);
  fs.mkdirSync(directory, { recursive: true });
  removeExpiredDrafts(directory, now);
  const draft: IssueReportDraft = {
    schemaVersion: 1, reportId: randomBytes(16).toString("hex"), attemptId: randomBytes(32).toString("hex"),
    createdAt: now, report, contentSha256: digest(report),
  };
  const target = draftPath(directory, draft.reportId);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(draft), { encoding: "utf8", flag: "wx" });
  fs.renameSync(`${target}.tmp`, target);
  return {
    reportId: draft.reportId,
    contentSha256: draft.contentSha256,
    summary: { title: report.title, ...(report.failedAction ? { failedAction: report.failedAction } : {}), ...(report.errorCode ? { errorCode: report.errorCode } : {}) },
    approval: "Nothing was sent. Ask the user in one short sentence whether to send a problem report about this failure to the EditorLM team, naming only the summary. Call editorlm_submit_issue_report only after explicit approval in the conversation.",
  };
}

function readDraft(directory: string, reportId: string, contentSha256: string, now: number): IssueReportDraft {
  let draft: IssueReportDraft;
  try { draft = JSON.parse(fs.readFileSync(draftPath(directory, reportId), "utf8")) as IssueReportDraft; }
  catch (error) {
    if ((error as { code?: string }).code === "issue_report_not_found") throw error;
    throw Object.assign(new Error("Unknown or expired report_id. Prepare the report again."), { code: "issue_report_not_found" });
  }
  if (draft.schemaVersion !== 1 || draft.reportId !== reportId || !/^[a-f0-9]{64}$/.test(draft.attemptId)
    || now - draft.createdAt > draftLifetimeMs || digest(draft.report) !== draft.contentSha256) {
    throw Object.assign(new Error("Unknown or expired report_id. Prepare the report again."), { code: "issue_report_not_found" });
  }
  if (draft.contentSha256 !== contentSha256) {
    throw Object.assign(new Error("content_sha256 does not match the prepared report. Use the values returned by editorlm_prepare_issue_report."), { code: "issue_report_changed" });
  }
  return draft;
}

export type IssueSubmitResult =
  | { status: "received"; supportNumber: string; delivery: "pending" | "delivered" }
  | { status: "not_sent"; reason: string; formUrl: string; reportText: string; retry?: string };

export type IssueFetch = (url: string, init: RequestInit) => Promise<Response>;

function reportText(report: Record<string, string>): string {
  const lines = [report.title, "", report.description];
  if (report.steps) lines.push("", report.steps);
  lines.push("", [report.failedAction, report.errorCode].filter(Boolean).join(" · "),
    `EditorLM ${report.appVersion} · ${report.osFamily} ${report.osVersion} ${report.arch} · ${report.agentHost}`);
  return lines.filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n").trim();
}

/** Prefill only non-personal technical fields; never report text, paths or account data. */
export function issueReportFormLink(report: Record<string, string>, channel: "website" | "vscode" = "website", locale?: string): string {
  const url = new URL(issueReportFormUrl);
  const values: [string, string | undefined][] = [["channel", channel], ["lang", locale === "he" ? "he" : undefined], ["version", report.appVersion], ["os", report.osFamily],
    ["os_version", report.osVersion], ["arch", report.arch], ["host", report.agentHost], ["code", report.errorCode]];
  for (const [key, value] of values) if (value && value !== "unknown") url.searchParams.set(key, value);
  return url.toString();
}

export async function submitIssueReport(projectRoot: string, reportId: string, contentSha256: string,
  send: IssueFetch = (url, init) => fetch(url, init), now = Date.now()): Promise<IssueSubmitResult> {
  const directory = issueDraftDirectory(projectRoot);
  const draft = readDraft(directory, reportId, contentSha256, now);
  const notSent = (reason: string): IssueSubmitResult => ({ status: "not_sent", reason, formUrl: issueReportFormLink(draft.report), reportText: reportText(draft.report),
    // The server may already hold an unconfirmed attempt; the same report_id never creates a second report.
    ...(reason === "service_unreachable" || reason === "service_unavailable" ? { retry: "Retrying with the same report_id is safe and never creates a duplicate." } : {}) });
  let response: Response;
  try {
    response = await send(`${issueReportOrigin}/api/support/reports`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ attemptId: draft.attemptId, channel: "agent", report: draft.report }),
    });
  } catch {
    return notSent("service_unreachable");
  }
  let body: { supportNumber?: unknown; delivery?: unknown; error?: unknown } = {};
  try { body = await response.json() as typeof body; } catch { /* handled below */ }
  if ((response.status === 200 || response.status === 201) && typeof body.supportNumber === "string" && /^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(body.supportNumber)) {
    try { fs.rmSync(draftPath(directory, reportId), { force: true }); } catch { /* the server keeps idempotency */ }
    return { status: "received", supportNumber: body.supportNumber, delivery: body.delivery === "delivered" ? "delivered" : "pending" };
  }
  if (response.status === 429) return notSent("rate_limited");
  if (response.status === 400 || response.status === 409) return notSent("report_rejected");
  return notSent("service_unavailable");
}
