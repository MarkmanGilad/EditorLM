import { attentionText } from "./panelMessages.js";
import { sourceActionText, type sourceActionMessages } from "./sourceActionMessages.js";
import { sourceLocale } from "./sourceMessages.js";
import * as vscode from "vscode";
import { agentHosts, claudeAgentHost, copilotAgentHost } from "../core/agentHosts.js";
import { noteDesktopIssue, type DesktopIssue } from "../gateway/desktopSession.js";
import { focusSelectedAgent, selectedProjectAgents } from "../integrations/agentNavigation.js";
import { sourceFeedbackTooltip, unreadableOfficeHelp, type SourceFeedback } from "../sources/sourceReadinessFeedback.js";

const command = "editorlm.showSourceFailures";
const storageKey = "editorlm.desktopSourceFailures";
type SavedFailure = { id: string; version: string; domain: string; code?: string };
type Incident = { source: SourceFeedback; domain: string; retrying: boolean };

export function sourceIssue(source: SourceFeedback, domain: string): DesktopIssue {
  const code = source.errors?.find(error => error.domain === domain && !error.automaticRetry)?.code;
  if (code === "registry_busy" || code === "source_registry_rejected") return "source_registry_failed";
  if (["source_file_unstable", "source_file_access_failed", "source_rename_eperm"].includes(code ?? "")) return "source_locked";
  if (domain === "embedding") return "source_index_failed";
  if (domain === "completion") return "source_review_failed";
  if (code === "azure_ocr_consent_required") return "source_ocr_consent";
  if (code === "azure_ocr_allowance_required") return "source_ocr_allowance";
  if (source.ocrRetry || code?.startsWith("azure_ocr_")) return "source_ocr_failed";
  if (/\.pdf$/i.test(source.path)) return "source_pdf_failed";
  if (/\.(?:docx?|xlsx?|pptx?|odt|rtf|csv)$/i.test(source.path)) return "source_office_failed";
  if (/\.(?:msg|eml)$/i.test(source.path)) return "source_email_failed";
  if (/\.(?:md|txt|html?)$/i.test(source.path)) return "source_text_failed";
  return "source_other_failed";
}

export class DesktopSourceFailures {
  private incidents = new Map<string, Incident>();
  private saved: { root: string; failures: SavedFailure[] } | undefined;
  private root?: string;
  private readable = false;

  constructor(private readonly state: vscode.Memento, private readonly locale: () => string,
    private readonly workspaceRoot: () => string | undefined) {
    this.saved = state.get(storageKey);
  }

  register(): vscode.Disposable {
    return vscode.commands.registerCommand(command, () => this.showCurrent());
  }

  get available(): boolean {
    return this.readable && this.root === this.workspaceRoot() && this.incidents.size > 0;
  }

  showCurrent(): Promise<void> {
    return this.show([...this.incidents.values()], true);
  }

  reset(): void {
    this.incidents.clear();
    this.root = undefined;
    this.readable = false;
  }

  update(root: string, sources: ReadonlyMap<string, SourceFeedback>, unavailable: boolean): void {
    if (this.root !== root) this.reset();
    this.root = root;
    this.readable = !unavailable;
    if (unavailable) return;
    const remembered = new Map((this.saved?.root === root ? this.saved.failures : []).map(f => [f.id, f]));
    const next = new Map<string, Incident>();
    const fresh: Incident[] = [];
    const failures: SavedFailure[] = [];
    for (const source of sources.values()) {
      if (source.system || !source.sourceId || !source.versionId) continue;
      const saved = remembered.get(source.sourceId);
      const previousDomain = saved?.version === source.versionId ? saved.domain : undefined;
      const error = source.errors?.find(e => !e.automaticRetry);
      const domain = error?.domain ?? previousDomain;
      if (!domain) continue;
      const status = domain === "embedding" ? source.embedding : domain === "extraction" ? source.extraction : source.completion;
      if (!error && (status === "not_required" || (domain === "embedding" ? source.embedded : status === "finished"))) continue;
      const retrying = !error;
      const previous = this.incidents.get(source.path);
      const same = previous && previous.source.sourceId === source.sourceId && previous.source.versionId === source.versionId
        && previous.domain === domain && previous.retrying === retrying
        && previous.source.errors?.find(e => !e.automaticRetry)?.code === error?.code;
      const incident = same ? previous : { source, domain, retrying };
      incident.source = source;
      next.set(source.path, incident);
      // Processing can briefly replace a failure while the same revision
      // retries. Keep its prior reason until recovery or a different issue.
      const code = error?.code ?? saved?.code;
      failures.push({ id: source.sourceId, version: source.versionId, domain, code });
      if (error && (previousDomain !== domain || saved?.code !== error.code)) fresh.push(incident);
    }
    this.incidents = next;
    const saved = { root, failures };
    if (JSON.stringify(this.saved) !== JSON.stringify(saved)) {
      this.saved = saved;
      void this.state.update(storageKey, saved).then(undefined, () => {});
    }
    if (fresh.length) {
      for (const code of new Set(fresh.map(i => sourceIssue(i.source, i.domain)))) void noteDesktopIssue(code);
      void this.show(fresh);
    }
  }

  private t(key: keyof typeof sourceActionMessages, params?: Record<string, string | number>): string {
    return sourceActionText(this.locale(), key, params);
  }

  private countText(count: number): string {
    return attentionText(sourceLocale(this.locale()), count);
  }

  render(item: vscode.StatusBarItem): boolean {
    const count = this.incidents.size;
    item.command = count ? command : undefined;
    if (!count) return false;
    item.text = `$(warning) ${this.countText(count)}`;
    item.tooltip = this.t("showAffected");
    item.show();
    return true;
  }

  private current(i: Incident): boolean {
    return this.readable && this.root === this.workspaceRoot() && this.incidents.get(i.source.path) === i;
  }

  private async show(items: Incident[], requested = false): Promise<void> {
    if (!this.readable && items.length) {
      void vscode.window.showInformationMessage(this.t("unavailable"));
      return;
    }
    let selected = items[0];
    if (!selected) return;
    const report = this.t("report");
    const reportIssues = async (affected: Incident[]) => {
      const codes = new Set(affected.filter(i => this.current(i)).map(i => sourceIssue(i.source, i.domain)));
      if (!codes.size) return;
      for (const code of codes) await noteDesktopIssue(code);
      await vscode.commands.executeCommand("editorlm.desktopDiagnostics");
    };
    if (items.length > 1) {
      const view = this.t("showDocuments");
      if (!requested) {
        const answer = await vscode.window.showWarningMessage(`EditorLM · ${this.countText(items.length)}`, view, report);
        if (answer === report) return reportIssues(items);
        if (answer !== view) return;
      }
      const choices = items.filter(i => this.current(i)).map(incident => ({ label: incident.source.path, incident }));
      if (!choices.length) return;
      const picked = await vscode.window.showQuickPick(choices, { title: this.t("chooseDocument") });
      if (!picked) return;
      selected = picked.incident;
    }
    if (!this.current(selected)) return;
    // Isolate the display name only. Retry arguments must use the original source path.
    const name = "\u2068" + selected.source.path.split("/").pop() + "\u2069";
    const ocr = selected.domain === "extraction" ? selected.source.ocrRetry : undefined;
    const stopped = selected.domain === "embedding" ? "stoppedIndexing"
      : selected.domain === "completion" ? "stoppedChecks" : "stoppedText";
    const message = this.t(ocr ? (ocr !== "settings_unknown" && ocr.mode !== "ocr" ? "stoppedPages" : "stoppedOcr")
      : selected.retrying ? "pending" : stopped, {name});
    const retry = this.t("retry");
    const details = this.t("details");
    const needsConsent = selected.source.errors?.some(error => error.domain === selected.domain && error.code === "azure_ocr_consent_required");
    const openAccount = this.t("openAccount");
    const consentMessage = this.t("ocrApproval", {name});
    const unreadable = !selected.retrying && selected.source.errors?.some(e => e.domain === selected.domain && e.code === "source_office_unreadable");
    let choice = requested ? details : await vscode.window.showWarningMessage(needsConsent ? consentMessage : message,
      ...(needsConsent ? [openAccount, retry, details] : selected.retrying ? [details] : [retry, details]), report);
    if (!this.current(selected)) return;
    if (choice === details) {
      choice = await vscode.window.showInformationMessage(selected.source.path, {
        modal: true, detail: unreadable ? unreadableOfficeHelp(this.locale()) : sourceFeedbackTooltip(selected.source, this.locale()),
      }, ...(needsConsent ? [openAccount] : []), ...(!selected.retrying ? [retry] : []), report);
      if (!this.current(selected)) return;
    }
    if (choice === report) return reportIssues([selected]);
    if (needsConsent && choice === openAccount) {
      await vscode.commands.executeCommand("editorlm.myAccount");
    } else if (choice === retry) {
      const file = JSON.stringify(selected.source.path);
      const version = selected.source.versionId;
      const args = ocr && ocr !== "settings_unknown" ? JSON.stringify({source: selected.source.path, ...ocr})
        : this.t("originalRoute");
      if (!version) return;
      const stage = selected.domain === "embedding" ? this.t("indexing")
        : selected.domain === "completion" ? this.t("sourceChecks") : this.t("processing");
      const prompt = ocr
        ? this.t("retryOcr", {file, version, args})
        : this.t("retryStep", {file, version, stage: stage.toLowerCase()});
      try { await this.openRequest(selected, prompt); }
      catch { void vscode.window.showErrorMessage(this.t("openFailed")); }
    }
  }

  private async openRequest(incident: Incident, prompt: string): Promise<void> {
    const hosts = await selectedProjectAgents();
    if (!this.current(incident)) return;
    if (!hosts.length) {
      void vscode.window.showInformationMessage(this.t("selectInSettings"));
      return;
    }
    const host = hosts.length === 1 ? hosts[0] : (await vscode.window.showQuickPick(
      hosts.map(host => ({ label: agentHosts[host].label, host })), { title: this.t("chooseAssistant") }))?.host;
    if (!host || !this.current(incident)) return;
    if (hosts.length > 1 && (!(await selectedProjectAgents()).includes(host) || !this.current(incident))) return;
    if (host === copilotAgentHost) {
      await vscode.commands.executeCommand(agentHosts[host].panelCommand, { query: prompt, isPartialQuery: true });
    } else if (host === claudeAgentHost) {
      await vscode.commands.executeCommand(agentHosts[host].panelCommand, { prompt });
    } else if (await focusSelectedAgent(host) && this.current(incident)) {
      await vscode.env.clipboard.writeText(prompt);
      const pasteCommand = "_editorlm.pasteCodexDraft";
      if (this.current(incident) && await vscode.commands.executeCommand<boolean>(pasteCommand).then(value => value, () => false)) return;
      void vscode.window.showInformationMessage(this.t("copied"));
    }
  }
}
