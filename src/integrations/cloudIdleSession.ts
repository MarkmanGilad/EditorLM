import * as vscode from "vscode";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { CloudIdleSession, type IdleWorkState, type IdleAgentProcess, type IdleAgentProvider } from "../core/cloudIdleSession.js";
import { serviceDeployment } from "../gateway/serviceDeployment.js";
import { registerAutomaticWorkFence } from "../gateway/automaticCloudWork.js";
import { createReader } from "../gateway/cloudFundingReader.js";
import { createOwnerStopReader } from "../gateway/cloudOwnerStopReader.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";
import { cloudClaudeActivity, cloudCodexActivity, type ClaudeHold } from "./cloudClaudeActivity.js";

const sessions = new WeakMap<vscode.ExtensionContext, CloudIdleSession>();
export function cloudIdleSession(context: vscode.ExtensionContext): CloudIdleSession | undefined { return sessions.get(context); }

/** Uses native editor events and Save All. No document text, paths, commands,
 * chat messages or credentials are returned in idle evidence. */
export function registerCloudIdleSession(context: vscode.ExtensionContext, background: () => Promise<IdleWorkState>): void {
  const target = serviceDeployment();
  if (process.platform !== "linux" || target.name !== "credits-new-azure") return;
  let browser: { identity: string; sequence: number } | undefined;
  let inputHoldId: string | undefined;
  let browserRead: Promise<boolean> | undefined;
  const readAgents = async (hold?: ClaudeHold) => {
    const started = performance.now();
    const results = await Promise.all([cloudClaudeActivity(hold), cloudCodexActivity(hold)]);
    // Discount the whole shared read interval, including the slower provider.
    const elapsed = Math.ceil(performance.now() - started);
    const remaining = hold ? Math.max(0, Math.min(...results.map(r => r.remainingMs ?? 0)) - elapsed) : 0;
    const codexVersion = results[1].version;
    const claudeVersion = results[0].version;
    const claudeVersionKnown = results[0].processes.length === 0
      || claudeVersion === "2.1.294" || claudeVersion === "2.1.331";
    const codexVersionKnown = results[1].processes.length === 0
      || codexVersion === "26.1002.51308" || codexVersion === "26.1117.41037";
    const state: IdleWorkState = !claudeVersionKnown || !codexVersionKnown || results.some(r => r.state === "unknown") ? "unknown"
      : results.some(r => r.state === "busy") ? "busy"
      : hold && (results.some(r => r.holdId !== hold.holdId) || remaining <= 0) ? "unknown" : "idle";
    const fenceProviders: IdleAgentProvider[] = [];
    if (hold && results[0].fenced) fenceProviders.push("claude");
    if (hold && results[1].fenced) fenceProviders.push("codex");
    const processes: IdleAgentProcess[] = [
      ...results[0].processes.map(p => ({ ...p, provider: "claude" as const,
        version: claudeVersion as "2.1.294" | "2.1.331" })),
      ...results[1].processes.map(p => ({ ...p, provider: "codex" as const,
        version: codexVersion as "26.1002.51308" | "26.1117.41037" })),
    ];
    return { state, processes, fenceProviders, remaining };
  };
  const requestBrowser = async (action: "snapshot" | "hold", fields: Record<string, unknown> = {}) => {
    const nonce = randomUUID(), started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        vscode.commands.executeCommand<unknown>(`_editorlm.cloudIdle.${action}`, { nonce, ...fields }),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1800); }),
      ]);
      if (!result || typeof result !== "object" || Array.isArray(result)) return undefined;
      const r = result as Record<string, unknown>, elapsed = performance.now() - started;
      if (Object.keys(r).sort().join() !== "holdId,holdRemainingMs,identity,idleForMs,known,nonce,schemaVersion,sequence"
        || r.schemaVersion !== 2 || r.nonce !== nonce || r.known !== true
        || typeof r.identity !== "string" || !/^[a-f0-9-]{36}$/.test(r.identity)
        || !Number.isSafeInteger(r.sequence) || Number(r.sequence) < 0
        || !Number.isSafeInteger(r.idleForMs) || Number(r.idleForMs) < 0
        || !(r.holdId === null || typeof r.holdId === "string" && /^[a-f0-9]{64}$/.test(r.holdId))
        || !Number.isSafeInteger(r.holdRemainingMs) || Number(r.holdRemainingMs) < 0 || Number(r.holdRemainingMs) > 15000
        || r.holdId === null && r.holdRemainingMs !== 0
        || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 1800) return undefined;
      return { identity: r.identity, sequence: Number(r.sequence), holdId: r.holdId as string | null,
        remaining: Math.max(0, Number(r.holdRemainingMs) - Math.ceil(elapsed)) };
    } catch { return undefined; }
    finally { if (timer) clearTimeout(timer); }
  };
  const readBrowser = async (): Promise<boolean> => {
    if (browserRead) return browserRead;
    browserRead = (async () => {
      const r = await requestBrowser("snapshot");
      if (!r || r.holdId !== (inputHoldId ?? null) || inputHoldId && r.remaining <= 0) return false;
      const next = { identity: r.identity, sequence: r.sequence };
      if (!browser || browser.identity !== next.identity || browser.sequence !== next.sequence) session.activity();
      const ordered = !browser || browser.identity !== next.identity || next.sequence >= browser.sequence;
      browser = next;
      return ordered;
    })();
    try { return await browserRead; }
    finally { browserRead = undefined; }
  };
  const dirty = () => vscode.workspace.textDocuments.some(d => d.isDirty)
    || vscode.workspace.notebookDocuments.some(d => d.isDirty)
    || vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.isDirty));
  const session = new CloudIdleSession(target.id!, {
    now: () => performance.now(), dirty, funding: createReader(target.id!), ownerStop: createOwnerStopReader(target.id!),
    agents: async holdId => {
      const result = await readAgents(holdId ? { action: "status", holdId } : undefined);
      if (result.state !== "idle" || holdId && inputHoldId !== holdId)
        return { state: "unknown", processes: [], fenceProviders: [] };
      return result;
    },
    acquireInput: async holdId => {
      if (!browser || inputHoldId && inputHoldId !== holdId) return 0;
      const expected = browser;
      inputHoldId = holdId;
      const r = await requestBrowser("hold", { ...expected, holdId });
      if (!r || inputHoldId !== holdId || r.holdId !== holdId
        || r.identity !== expected.identity || r.sequence !== expected.sequence) return 0;
      const started = performance.now();
      const native = await readAgents({ action: "prepare", holdId });
      return inputHoldId === holdId && native.state === "idle"
        ? Math.max(0, Math.min(r.remaining - Math.ceil(performance.now() - started), native.remaining)) : 0;
    },
    releaseInput: async holdId => {
      if (inputHoldId === holdId) inputHoldId = undefined;
      try { await Promise.all([cloudClaudeActivity({ action: "cancel", holdId }), cloudCodexActivity({ action: "cancel", holdId })]); }
      finally { await vscode.commands.executeCommand("_editorlm.cloudIdle.release", { holdId }); }
    },
    disconnect: async holdId => {
      if (!browser || inputHoldId !== holdId) return false;
      const expected = browser, nonce = randomUUID();
      // The origin comes from the protected operator deployment, never from a
      // root RPC argument, a project setting or a browser query parameter.
      const response = await vscode.commands.executeCommand<unknown>("_editorlm.cloudIdle.disconnect",
        { nonce, ...expected, holdId, accountOrigin: target.origins["account-web"] });
      if (!response || typeof response !== "object" || Array.isArray(response)) return false;
      const r = response as Record<string, unknown>;
      return Object.keys(r).sort().join() === "holdId,identity,nonce,requested,schemaVersion,sequence"
        && r.schemaVersion === 1 && r.nonce === nonce && r.holdId === holdId
        && r.identity === expected.identity && r.sequence === expected.sequence && r.requested === true;
    },
    background: async () => {
      if (!await readBrowser()) return "unknown";
      // An open terminal has no proven command-idle contract at this boundary.
      if (vscode.tasks.taskExecutions.length || vscode.window.terminals.length) return "busy";
      const nativeHold = inputHoldId;
      const native = await readAgents(nativeHold ? { action: "status", holdId: nativeHold } : undefined);
      if (native.state !== "idle") return native.state;
      if (nativeHold && inputHoldId !== nativeHold) return "unknown";
      return background();
    },
    save: async () => {
      // Never invent a name for an untitled document or dismiss its save prompt.
      if (vscode.workspace.textDocuments.some(d => d.isDirty && d.isUntitled)
        || vscode.workspace.notebookDocuments.some(d => d.isDirty && d.isUntitled)) return false;
      return await vscode.workspace.saveAll(false) && !dirty();
    },
    warn: (remainingMs, resume) => {
      const he = getInterfaceLocale() === "he", minutes = Math.ceil(remainingMs / 60_000);
      const action = he ? "המשך עבודה" : "Keep working";
      void vscode.window.showWarningMessage(he
        ? `לא זוהתה עבודה. הסשן ינותק בעוד ${minutes} דקות אם לא תחזור לעבוד.`
        : `No work was detected. This session will disconnect in ${minutes} minutes unless you resume work.`, action)
        .then(choice => { if (choice === action) resume(); }, () => session.activity());
    },
    warnUsage: (minutes, resume) => {
      const he = getInterfaceLocale() === "he", action = he ? "המשך עבודה" : "Keep working";
      void vscode.window.showWarningMessage(he
        ? `הסביבה עדיין פועלת. במשך ${minutes} דקות לא זוהתה בה עבודת עורך או עבודת רקע.`
        : `Your environment is still running. No editor or background work has been detected for ${minutes} minutes.`, action)
        .then(choice => { if (choice === action) resume(); }, () => session.activity());
    },
  });
  sessions.set(context, session);
  context.subscriptions.push(registerAutomaticWorkFence(() => session.beginWork()));
  const activity = () => session.activity();
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(event => { if (event.contentChanges.length) activity(); }),
    vscode.workspace.onDidChangeNotebookDocument(activity),
    vscode.workspace.onDidChangeWorkspaceFolders(activity),
    vscode.window.onDidChangeActiveTextEditor(activity),
    vscode.window.onDidChangeTextEditorSelection(activity),
    vscode.window.onDidChangeTextEditorVisibleRanges(activity),
    vscode.window.onDidChangeWindowState(activity),
    vscode.window.tabGroups.onDidChangeTabs(activity),
    vscode.window.onDidOpenTerminal(activity), vscode.window.onDidCloseTerminal(activity),
    vscode.window.onDidChangeActiveTerminal(activity),
    vscode.tasks.onDidStartTask(activity), vscode.tasks.onDidEndTask(activity),
    new vscode.Disposable(() => { session.dispose(); sessions.delete(context); }),
  );
}
