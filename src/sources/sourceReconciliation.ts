import { projectMigrationReady } from "../project/projectMigrationGate.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import { processWatchedSourceChanges, type BasicProcessingResult } from "./basicProcessing.js";
import type { SourceRegistrationOptions } from "../capabilities/managedSourceIdentities.js";
import { capabilityMessage } from "../ui/capabilityMessages.js";
import { noteDesktopIssue } from "../gateway/desktopSession.js";

export interface SourceReconciliationState {
  timer?: ReturnType<typeof setTimeout>;
  firstChange?: number;
  retryTimer?: ReturnType<typeof setTimeout>;
  retryCount?: number;
  fileRetries?: Map<string, {timer:ReturnType<typeof setTimeout>; attempts:number}>;
  root?: string;
  absenceTimer?: ReturnType<typeof setTimeout>;
  missingSince?: Map<string, number>;
  disposed?: boolean;
  onReconciled?: (root: string) => Promise<void>;
  run: Promise<void>;
  pending: Map<string, SourceWatcherChange>;
  queuedRuns?: number;
  registrationOptions?: SourceRegistrationOptions;
}

type SourceWatcherChange = "upsert" | "remove";

interface SourceReconciliationRefresher {
  refresh(): void;
}

/** A locked source may never emit another change after a sync client lets
 * go of it. Retry that path only, without delaying already readable files. */
export function retryLockedSources(root: vscode.Uri, results: readonly BasicProcessingResult[],
  provider: SourceReconciliationRefresher, state: SourceReconciliationState): void {
  if (state.disposed || !vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1
    || vscode.workspace.workspaceFolders[0].uri.fsPath !== root.fsPath) return;
  for (const {relativePath, temporaryAccessFailure} of results) {
    const previous = state.fileRetries?.get(relativePath);
    if (previous) clearTimeout(previous.timer);
    state.fileRetries?.delete(relativePath);
    if (!temporaryAccessFailure) continue;
    const attempts = previous?.attempts ?? 0;
    if (attempts >= 3) {
      void noteDesktopIssue("source_locked");
      continue;
    }
    const timer = setTimeout(() => {
      if (state.disposed || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath !== root.fsPath) return;
      scheduleSourceReconciliation(vscode.Uri.joinPath(root, relativePath), "upsert", provider, state);
    }, 2000 * 2 ** attempts);
    timer.unref?.();
    state.fileRetries ??= new Map();
    state.fileRetries.set(relativePath,{timer,attempts:attempts+1});
  }
}

function clearFileRetries(state: SourceReconciliationState): void {
  for (const {timer} of state.fileRetries?.values() ?? []) clearTimeout(timer);
  state.fileRetries?.clear();
}

export function scheduleSourceReconciliation(
  sourceUri: vscode.Uri,
  change: SourceWatcherChange,
  provider: SourceReconciliationRefresher,
  state: SourceReconciliationState,
): void {
  const folders = vscode.workspace.workspaceFolders;
  const root = folders?.length === 1 ? folders[0].uri : undefined;
  if (!root || root.scheme !== "file" || !vscode.workspace.isTrusted || state.disposed) {
    return;
  }
  const relativePath = vscode.workspace.asRelativePath(sourceUri, false).replace(/\\/g, "/");
  if (!(relativePath === "sources" || relativePath.startsWith("sources/"))) {
    return;
  }
  if (state.root !== root.fsPath) {
    if (state.root !== undefined) clearFileRetries(state);
    state.root = root.fsPath;
    state.pending.clear();
    state.missingSince = undefined;
    state.retryCount = 0;
    state.firstChange = undefined;
    clearTimeout(state.absenceTimer);
    clearTimeout(state.retryTimer);
    state.retryTimer = undefined;
  }
  if (change === "remove" && state.fileRetries?.has(relativePath)) {
    clearTimeout(state.fileRetries.get(relativePath)!.timer);
    state.fileRetries.delete(relativePath);
  }
  state.pending.set(relativePath, change);
  state.firstChange ??= Date.now();
  if (state.timer) {
    clearTimeout(state.timer);
  }
  state.timer = setTimeout(() => {
    state.timer = undefined;
    state.firstChange = undefined;
    const changes = new Map(state.pending);
    state.pending.clear();
    state.queuedRuns = (state.queuedRuns ?? 0) + 1;
    state.run = state.run
      .then(() => runSourceReconciliation(root, provider, state, changes))
      .catch((error) => reportSourceReconciliationError(error))
      .finally(() => { state.queuedRuns = state.queuedRuns! - 1; });
  }, Math.max(1, Math.min(750, state.firstChange + 3_000 - Date.now())));
}

async function runSourceReconciliation(
  root: vscode.Uri,
  provider: SourceReconciliationRefresher,
  state: SourceReconciliationState,
  changes: ReadonlyMap<string, SourceWatcherChange>,
): Promise<void> {
  const current = () => !state.disposed && vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1
    && vscode.workspace.workspaceFolders[0].uri.fsPath === root.fsPath;
  if (!current() || !await pathExists(path.join(root.fsPath, ".editorlm", "PROJECT_MAP.md"))) {
    return;
  }
  if (!await projectMigrationReady(root.fsPath)) return;
  // Events are hints only. A settled snapshot avoids choosing a different
  // identity when the OS reports create before delete for the same rename.
  state.missingSince ??= new Map();
  try {
    const results = await processWatchedSourceChanges(root.fsPath, changes, { missingSince: state.missingSince, now: Date.now(), graceMs: 60_000 }, state.registrationOptions);
    if (!current()) return;
    retryLockedSources(root, results, provider, state);
    state.retryCount = 0;
  } catch (error) {
    if (!current()) return;
    const attempt = state.retryCount ?? 0;
    if (attempt >= 3 || !["source_file_unstable","registry_busy","EBUSY","EACCES","EPERM","EAGAIN","ENOENT"]
      .includes((error as NodeJS.ErrnoException)?.code ?? "")) {
      state.retryCount = 0;
      throw error;
    }
    // Rescan the current directory after a move, download or lock. Keep
    // prior absence times and never replay stale paths over a newer save.
    if (!state.retryTimer) {
      state.retryCount = attempt + 1;
      state.retryTimer = setTimeout(() => {
        state.retryTimer = undefined;
        if (current()) scheduleSourceReconciliation(vscode.Uri.joinPath(root, "sources"), "upsert", provider, state);
      }, 1000 * 2 ** attempt);
      state.retryTimer.unref?.();
    }
    return;
  }
  if (state.absenceTimer) clearTimeout(state.absenceTimer);
  state.absenceTimer = undefined;
  if (!state.disposed && state.missingSince.size) {
    const delay = Math.max(1, Math.min(...state.missingSince.values()) + 60_000 - Date.now());
    state.absenceTimer = setTimeout(() => {
      state.absenceTimer = undefined;
      state.queuedRuns = (state.queuedRuns ?? 0) + 1;
      state.run = state.run.then(() => runSourceReconciliation(root, provider, state, new Map()))
        .catch(error => reportSourceReconciliationError(error))
        .finally(() => { state.queuedRuns = state.queuedRuns! - 1; });
    }, delay);
  }
  if (!state.disposed) await state.onReconciled?.(root.fsPath);
  provider.refresh();
}

export function disposeSourceReconciliation(state: SourceReconciliationState): void {
  state.disposed = true;
  clearFileRetries(state);
  if (state.timer) clearTimeout(state.timer);
  if (state.retryTimer) clearTimeout(state.retryTimer);
  if (state.absenceTimer) clearTimeout(state.absenceTimer);
}

export function reportSourceReconciliationError(error: unknown): void {
  void noteDesktopIssue("source_registry_failed");
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("medical_source_")) {
    void vscode.window.showErrorMessage(capabilityMessage(error, "en"));
    return;
  }
  void vscode.window.showErrorMessage(`EditorLM could not update the local source registry: ${message}`);
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
