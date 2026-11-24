import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { IdleWorkState } from "../core/cloudIdleSession.js";

export type ClaudeActivity = { state: IdleWorkState; processes: Array<{ pid: number; start: string }>;
  holdId?: string | null; remainingMs?: number; fenced?: boolean; version?: string };
export type ClaudeHold = { action: "prepare" | "status" | "cancel"; holdId: string };

/** Read or briefly hold admission in the already-active native extension.
 * Never activate it, start a turn or inspect messages. Process identities
 * still require independent root checks; this cannot authorize VM shutdown. */
export async function cloudClaudeActivity(hold?: ClaudeHold): Promise<ClaudeActivity> {
  return nativeActivity("anthropic.claude-code", ["2.1.294", "2.1.331"], "claude", hold);
}

export async function cloudCodexActivity(hold?: ClaudeHold): Promise<ClaudeActivity> {
  return nativeActivity("openai.chatgpt", ["26.1002.51308", "26.1117.41037"], "codex", hold);
}

async function nativeActivity(extensionId: string, versions: readonly string[], provider: string, hold?: ClaudeHold): Promise<ClaudeActivity> {
  const unknown = (): ClaudeActivity => ({ state: "unknown", processes: [] });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const extension = vscode.extensions.getExtension(extensionId);
    if (hold && (!/^[a-f0-9]{64}$/.test(hold.holdId) || !["prepare", "status", "cancel"].includes(hold.action))) return unknown();
    if (extension && !versions.includes(extension.packageJSON.version)) return unknown();
    if (!extension || !extension.isActive) return { state: "idle", processes: [],
      ...(hold ? { holdId: hold.action === "cancel" ? null : hold.holdId, remainingMs: hold.action === "cancel" ? 0 : 15000, fenced: false } : {}) };
    const nonce = randomUUID(), started = performance.now();
    const value = await Promise.race([
      vscode.commands.executeCommand<unknown>(`_editorlm.cloudIdle.${provider}${hold ? "Hold" : ""}`, { nonce, ...hold }),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1800); }),
    ]);
    const elapsed = performance.now() - started;
    if (vscode.extensions.getExtension(extensionId) !== extension || !extension.isActive
      || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 1800
      || !value || typeof value !== "object" || Array.isArray(value)) return unknown();
    const r = value as Record<string, unknown>;
    if (Object.keys(r).sort().join() !== (hold ? "fenceReady,holdId,nonce,processes,remainingMs,schemaVersion,state" : "nonce,processes,schemaVersion,state") || r.schemaVersion !== 1
      || r.nonce !== nonce || !["idle", "busy", "unknown"].includes(String(r.state))
      || !Array.isArray(r.processes) || r.processes.length > 256
      || r.state !== "idle" && r.processes.length !== 0) return unknown();
    if (hold && (!(r.holdId === null || typeof r.holdId === "string" && /^[a-f0-9]{64}$/.test(r.holdId))
      || !Number.isSafeInteger(r.remainingMs) || Number(r.remainingMs) < 0 || Number(r.remainingMs) > 15000
      || r.holdId === null && r.remainingMs !== 0 || typeof r.fenceReady !== "boolean"
      || r.holdId !== null && r.fenceReady !== true)) return unknown();
    const processes: ClaudeActivity["processes"] = [], seen = new Set<number>();
    for (const value of r.processes) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return unknown();
      const p = value as Record<string, unknown>;
      if (Object.keys(p).sort().join() !== "pid,start" || !Number.isSafeInteger(p.pid) || Number(p.pid) <= 1
        || typeof p.start !== "string" || !/^[0-9]{1,32}$/.test(p.start) || seen.has(Number(p.pid))) return unknown();
      seen.add(Number(p.pid)); processes.push({ pid: Number(p.pid), start: p.start });
    }
    return { state: r.state as IdleWorkState, processes, version: extension.packageJSON.version,
      ...(hold ? { holdId: r.holdId as string | null, remainingMs: Math.max(0, Number(r.remainingMs) - Math.ceil(elapsed)), fenced: r.fenceReady as boolean } : {}) };
  } catch { return unknown(); }
  finally { if (timer) clearTimeout(timer); }
}
