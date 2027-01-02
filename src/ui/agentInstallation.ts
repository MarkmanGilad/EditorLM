import type { installationCopy } from "./installationMessages.js";
import type { DesktopStartStage } from "../integrations/desktopStartup.js";

export type InstallationPhase = "queued" | "connecting" | "downloading" | "verifying" | "installing" | "extracting" | "ready" | "failed";
export interface AgentInstallation {
  name: string;
  phase: InstallationPhase;
  received?: number;
  total?: number;
  primary?: boolean;
  files?: number;
  reason?: "store" | "checksum" | "registration" | "setup";
}

// Older desktop launchers expect both downloaded assistants to be ready.
export function requiredDesktopAgentsReady(rows: readonly AgentInstallation[] | undefined): boolean {
  const first = rows?.find(row => row.primary);
  if (first) return first.phase === "ready";
  return ["Codex", "Claude Code"].every(name => rows?.some(row => row.name === name && row.phase === "ready") === true);
}

interface InstallationElement {
  lang: string;
  dir: string;
  textContent: string | null;
  hidden: boolean;
  dataset: Record<string, string | undefined>;
  max: number;
  value: number;
  removeAttribute(name: string): void;
}
declare const document: { getElementById(id: string): InstallationElement | null };
declare const window: { addEventListener(type: "message", listen: (event: {data?: {type: string; rows: AgentInstallation[]}}) => void): void };

// This function runs inside the isolated welcome webview, with no extension-host dependencies.
export function mountAgentInstallation(copy: ReturnType<typeof installationCopy>, initial: AgentInstallation[], startup?: DesktopStartStage): void {
  const el = (id: string) => document.getElementById(id)!;
  const number = new Intl.NumberFormat(copy.locale);
  const percent = new Intl.NumberFormat(copy.locale, { style: "percent" });
  const render = (rows: AgentInstallation[]) => {
    const done = rows.filter(row => row.phase === "ready").length;
    const busy = rows.some(row => row.phase !== "ready" && row.phase !== "failed");
    const complete = done === rows.length;
    const usable = complete || rows.some(row => row.primary && row.phase === "ready");
    el("install-title").textContent = complete ? copy.complete
      : usable && busy ? copy.usable
      : busy ? copy.installing
      : copy.attention;
    el("install-help").textContent = complete ? copy.openProject
      : usable && busy ? copy.background
      : busy ? copy.wait
      : done ? copy.partial
      : copy.incomplete;
    for (const [i, row] of rows.entries()) {
      const stage = {
        queued: copy.queued, connecting: copy.connecting,
        downloading: copy.downloading, installing: copy.checking,
        verifying: copy.verifying,
        extracting: copy.extracted + " " + number.format(row.files || 0),
        ready: copy.installed, failed: ({
          store: copy.store,
          checksum: copy.checksum,
          registration: copy.registration,
          setup: copy.failed
        })[row.reason || "setup"]
      }[row.phase];
      const progress = el("install-progress-" + i);
      progress.hidden = ["queued", "failed", "ready"].includes(row.phase);
      let detail = stage;
      if (row.phase === "downloading" && row.received !== undefined) {
        if (row.total) detail += " · " + percent.format(Math.min(99, Math.floor(row.received * 100 / row.total)) / 100);
        // Isolate technical values to keep their logical order in RTL lines.
        detail += " · \u2066" + number.format(Math.floor(row.received / 1048576))
          + (row.total ? " / " + number.format(Math.ceil(row.total / 1048576)) : "") + " MiB\u2069";
      }
      if ((row.phase === "downloading" || row.phase === "extracting") && row.total) { progress.max = row.total; progress.value = row.received || 0; }
      else progress.removeAttribute("value");
      el("install-state-" + i).textContent = detail;
      el("install-row-" + i).dataset.phase = row.phase;
    }
    const showConsent = usable && startup === "consent";
    const notice = document.getElementById("install-language-notice");
    if (notice) notice.hidden = !showConsent;
    const help = el("install-help");
    help.lang = showConsent ? "en" : copy.locale;
    help.dir = help.lang === "en" ? "ltr" : copy.dir;
    if (startup && usable && (startup !== "ready" || complete)) {
      const stageText = {
        trust: [copy.confirmFolder, copy.trust],
        consent: [copy.consentTitle, copy.approval],
        preparing: [copy.preparing, copy.preparingHint],
        failed: [copy.setupFailed, copy.retry],
        ready: [copy.ready, copy.chat]
      }[startup];
      el("install-title").textContent = stageText[0];
      el("install-help").textContent = stageText[1];
    } else if (busy && startup && !usable) {
      el("install-help").textContent = copy.startupHint;
    }
    el("install-trust").hidden = !usable || startup !== "trust";
    el("install-approve").hidden = !showConsent;
    el("install-retry").hidden = startup !== "failed" && (busy || complete) && !rows.some(row => row.primary && row.phase === "failed");
    el("desktop-next").hidden = Boolean(startup) || !complete && (busy || !done) && el("desktop-next").dataset.required !== "true";
  };
  window.addEventListener("message", event => { if (event.data?.type === "agent-installation") render(event.data.rows); });
  render(initial);
}
