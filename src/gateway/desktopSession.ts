import { agentHosts, agentHostIds, codexAgentHost, desktopStarterHosts, isAgentHost, isAgentHostList, type AgentHost } from "../core/agentHosts.js";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";

export function desktopSessionFile(): string | undefined {
  if (process.platform !== "win32" && process.platform !== "darwin") return undefined;
  const locator = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  return locator && path.isAbsolute(locator) && /^session-[1-9][0-9]*\.json$/.test(path.basename(locator)) ? locator : undefined;
}

async function desktopRequest(action: string, timeout = 35000) {
  const locator = desktopSessionFile();
  if (!locator) return undefined;
  const { port, secret } = JSON.parse(await readFile(locator, "utf8"));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof secret !== "string" || !/^[0-9a-f]{64}$/.test(secret))
    throw Error("editorlm_desktop_session_invalid");
  const headers: Record<string, string> = { Authorization: "Bearer " + secret };
  if (action === "download-update" || action === "show-update" || action === "diagnostics") {
    headers["X-EditorLM-Locale"] = getInterfaceLocale();
  }
  const result = await fetch(`http://127.0.0.1:${port}/${action}`, {
    method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(timeout)
  });
  if (result.status === 401) return undefined;
  if (!result.ok) throw Object.assign(Error("editorlm_desktop_session_unavailable"), { status:result.status });
  return result;
}

// Losing either final acknowledgement can keep a prepared editor hidden or
// roll back a working update. Never replay user actions or token rotation.
async function notifyReady(action: "ready" | "workspace-ready") {
  const delays = [200, 800];
  for (let attempt = 0; ; attempt++) {
    try { return await desktopRequest(action, 3000); }
    catch (error) {
      const failure = error as { status?: number; name?: string; code?: string; cause?: {code?:string} };
      const temporary = failure.status === 503 || failure.name === "TimeoutError" ||
        ["ENOENT","EBUSY","EACCES","EPERM","ECONNRESET","ECONNREFUSED","UND_ERR_SOCKET"].includes(failure.cause?.code ?? failure.code ?? "");
      if (!temporary || attempt >= delays.length) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

const updatePhases = ["checking","connecting","downloading","verifying","verified","saving","opening","waitingWindows","retrying"] as const;
export interface DesktopUpdateStatus {
  currentVersion?: string; baseVersion?: string; availableVersion?: string;
  componentUpdate?: boolean; componentReady?: boolean; componentRestart?: boolean; installerReady?: boolean; busy: boolean;
  inlineOffer?: boolean; unsigned?: boolean; sizeMB?: number;
  phase?: typeof updatePhases[number]; percent?: number;
}

export function parseDesktopUpdateStatus(value: unknown): DesktopUpdateStatus {
  const data = value as Record<string, unknown> | null;
  const version = (v: unknown): v is string => typeof v === "string" && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(v);
  if (!data || !version(data.currentVersion) || typeof data.busy !== "boolean") throw Error("editorlm_desktop_update_invalid");
  const baseVersion = version(data.baseVersion) ? data.baseVersion : undefined;
  const component = data.componentUpdate === true;
  const current = (component ? data.currentVersion : baseVersion ?? data.currentVersion).split(".").map(Number);
  const next = version(data.availableVersion) ? data.availableVersion.split(".").map(Number) : undefined;
  const difference = next && (next[0] - current[0] || next[1] - current[1] || next[2] - current[2]);
  const phase = data.busy && updatePhases.find(item => item === data.phase);
  const percent = data.percent;
  const sizeMB = data.sizeMB;
  return {currentVersion: data.currentVersion, busy: data.busy, ...(baseVersion ? {baseVersion} : {}),
    ...(phase && {phase, ...(phase === "downloading" && typeof percent === "number" && Number.isInteger(percent) && percent >= 0 && percent <= 100 && {percent})}),
    ...(difference && difference > 0 ? {availableVersion: data.availableVersion as string,
      ...(!component && data.inlineOffer === true && {inlineOffer:true, unsigned:data.unsigned === true,
        ...(typeof sizeMB === "number" && Number.isInteger(sizeMB) && sizeMB > 0 && sizeMB <= 4096 && {sizeMB})}),
      ...(component ? {componentUpdate:true, ...(data.componentReady === true ?
        {componentReady:true, ...(data.componentRestart === true ? {componentRestart:true} : {})} : {})} : data.installerReady === true ? {installerReady:true} : {})} : {})};
}

const packageIds = ["openai.chatgpt", "anthropic.claude-code", "openai.codex-audio"];
const agentSteps = ["queued", "connecting", "retrying", "downloading", "verifying", "installing", "extracting", "ready", "failed"] as const;
export interface DesktopAgentStatus {
  id: string;
  phase: typeof agentSteps[number];
  received?: number;
  total?: number;
  reason?: string;
}

// Extraction reports file count and percent. Download reports bytes and length.
function agentInstallPercent(step: "extracting" | "downloading", received?: number, total?: number): number | undefined {
  if (total === undefined || !Number.isSafeInteger(total) || total < 0) return;
  if (step === "extracting") return total <= 100 ? total : undefined;
  if (!total || total > 2**30 || received === undefined || !Number.isSafeInteger(received) || received < 0 || received > total) return;
  return Math.floor(100 * received / total);
}

function startupHosts(value: unknown): AgentHost[] | undefined {
  if (typeof value !== "string") return;
  if (value === "legacy") return [...desktopStarterHosts()];
  const hosts = value.split(",").map(id => agentHostIds.find(host => agentHosts[host].extensionId.toLowerCase() === id));
  if (isAgentHostList(hosts, { allowEmpty:false, duplicates:"reject", maxLength:agentHostIds.length })) return hosts;
}

export async function desktopStartupAgents() {
  if (process.platform !== "darwin" || process.env.EDITORLM_DESKTOP_AGENT_PREFERENCES !== "1") return;
  const data = await (await desktopRequest("agent-startup", 3000))?.json() as {current?: unknown} | undefined;
  const hosts = startupHosts(data?.current);
  if (hosts && typeof data?.current === "string") return { current:data.current, hosts };
}

export async function saveDesktopStartupAgents(expected: string, hosts: AgentHost[]) {
  if (process.platform !== "darwin" || process.env.EDITORLM_DESKTOP_AGENT_PREFERENCES !== "1" ||
      !startupHosts(expected) || !isAgentHostList(hosts, {allowEmpty:false, duplicates:"reject", maxLength:agentHostIds.length}))
    throw Error("desktop_agent_selection_unavailable");
  const current = hosts.map(host => agentHosts[host].extensionId.toLowerCase()).join(",");
  const data = await (await desktopRequest("agent-startup/" + expected + "/" + current, 10000))?.json() as
    {current?: unknown; error?: unknown; missing?: unknown} | undefined;
  if (data?.current === current) return { current, hosts };
  if (data?.error === "missing" && Array.isArray(data.missing) && data.missing.length > 0) {
    const missing = data.missing.map(id => hosts.find(host => agentHosts[host].extensionId.toLowerCase() === id));
    if (isAgentHostList(missing, {allowEmpty:false, duplicates:"reject", maxLength:hosts.length})) return { missing };
  }
  return data?.error === "busy" ? "busy" : "changed";
}

// The launcher owns verification and the single writer for extensions.json.
// Never repeat an add request on a polling timeout.
export async function addDesktopAgent(host: AgentHost, report: (phase: string, progress?: number) => void): Promise<void> {
  if (!isAgentHost(host) || !desktopSessionFile() || !process.env.EDITORLM_DESKTOP_SELECTED_AGENTS)
    throw Error("desktop_agent_selection_unavailable");
  let start = true, retrying = false;
  const previous = {downloading: 0, extracting: 0};
  const deadline = Date.now() + 45 * 60_000;
  while (Date.now() < deadline) {
    const response = await desktopRequest(`agent-${start ? "add" : "check"}/${host}`, 10000);
    const item = await response?.json() as {stage?: string; name?: string; step?: string; received?: number; total?: number} | undefined;
    if (item?.stage === "ready") return;
    if (!item || (item.stage !== "waiting" && item.stage !== "installing")) throw Error("desktop_agent_install_failed");
    // The launcher reports whichever parallel package spoke last. Only the
    // requested provider owns its counters. Never display a launcher-supplied name.
    if (item.stage === "waiting") report("waiting");
    else if (host === codexAgentHost && item.name === "Codex Audio") report("audio");
    else if (item.name !== agentHosts[host].label) report("installing");
    else {
      const step = item.step && agentSteps.some(s => s === item.step) ? item.step : item.stage;
      if (step === "retrying") retrying = true;
      if (step === "downloading" || step === "extracting") {
        let percent = agentInstallPercent(step, item.received, item.total);
        // A server can restart a download between polls. Show its actual new
        // percentage as a retry. A single extraction has no restart step.
        if (percent !== undefined && percent < previous[step]) {
          if (step === "downloading") retrying = true;
          else percent = undefined;
        }
        if (percent !== undefined) previous[step] = percent;
        report(step === "downloading" && retrying ? "retry-download" : step, percent);
      } else report(step);
    }
    start = false;
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  throw Error("desktop_agent_install_timeout");
}

export async function desktopAgentStatus(retry = false): Promise<DesktopAgentStatus[]> {
  const response = await desktopRequest(retry ? "agent-retry" : "agent-status", 3000);
  const items = response && (await response.json() as {items?:unknown})?.items;
  const count = (v: unknown) => v === undefined || typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 2**30;
  if (!Array.isArray(items) || items.length > packageIds.length ||
      items.some(row => !row || !packageIds.includes(row.id) || !agentSteps.includes(row.phase) ||
        !count(row.received) || !count(row.total) || row.phase === "extracting" && !(row.total <= 100)) ||
      new Set(items.map(row => row.id)).size !== items.length) throw Error("editorlm_desktop_agent_status_invalid");
  return items;
}

export async function desktopUpdateStatus(request: "update-status" | "update-offer" = "update-status"): Promise<DesktopUpdateStatus | undefined> {
  if (!desktopSessionFile()) return undefined;
  try {
    const response = await desktopRequest(request, 1500);
    return response ? parseDesktopUpdateStatus(await response.json()) : {busy:false};
  } catch { return {busy:false}; } // Older hosts still support the manual update command.
}

export interface DesktopUpdateCheck extends DesktopUpdateStatus {
  state: "available" | "current" | "unavailable" | "busy" | "preparing";
}

export function parseDesktopUpdateCheck(value: unknown): DesktopUpdateCheck {
  const status = parseDesktopUpdateStatus(value);
  const state = (value as Record<string, unknown>).state;
  if (!["available", "current", "unavailable", "busy", "preparing"].includes(String(state))
    || state === "available" && !status.availableVersion || state === "current" && status.availableVersion) throw Error("editorlm_desktop_update_invalid");
  return {...status, state: state as DesktopUpdateCheck["state"]};
}

export async function desktopCheckForUpdates(): Promise<DesktopUpdateCheck | undefined> {
  const result = await desktopRequest("update");
  return result ? parseDesktopUpdateCheck(await result.json()) : undefined;
}

export type DesktopIssue = "source_locked" | "source_registry_failed" | "source_ocr_consent" | "source_ocr_allowance" | "source_ocr_failed" | "source_index_failed" | "source_review_failed" | "source_pdf_failed" | "source_office_failed" | "source_email_failed" | "source_text_failed" | "source_other_failed" | "project_setup_failed";

/** No project data crosses the local broker. A support upload is always a
 * separate, previewed action. Older hosts retain their normal report button. */
export async function noteDesktopIssue(issue: DesktopIssue): Promise<void> {
  if (desktopSessionFile()) await desktopRequest("issue-" + issue, 1500).catch(() => undefined);
}

type DesktopSessionAction = "session" | "refresh" | "sign-out" | "ready" | "update" | "show-update" | "diagnostics" | "agent-failed" | "workspace-ready" | "workspace-failed" | "workspace-preparing" | "workspace-chat" | "workspace-trust" | "workspace-consent" | "workspace-agent-recovery";
export function desktopSession(action: "download-update"): Promise<"preparing" | "busy" | undefined>;
export function desktopSession(action: DesktopSessionAction): Promise<{accessToken: string; userId: string; expiresAt: number} | undefined>;
export async function desktopSession(action: DesktopSessionAction | "download-update") {
  const result = action === "ready" || action === "workspace-ready" ? await notifyReady(action) : await desktopRequest(action);
  if (!result) return undefined;
  if (action === "download-update") {
    // The launcher also sets busy on a successful download. Match both fields.
    try {
      const reply = await result.json() as {state?: unknown};
      if (reply?.state === "preparing" || reply?.state === "busy") {
        if (parseDesktopUpdateStatus(reply).busy === (reply.state === "busy")) return reply.state;
      }
    } catch { /* Older launchers may only acknowledge the action. Never replay it. */ }
    return undefined;
  }
  if (action !== "session" && action !== "refresh") return undefined;
  const data = await result.json() as { accessToken?: unknown; userId?: unknown; expiresAt?: unknown };
  if (typeof data.accessToken !== "string" || !/^[^\s\x00-\x1f]{1,16384}$/.test(data.accessToken)
      || typeof data.expiresAt !== "number" || !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()
      || typeof data.userId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.userId))
    throw Error("editorlm_desktop_session_invalid");
  return { accessToken: data.accessToken, userId: data.userId, expiresAt: data.expiresAt };
}
