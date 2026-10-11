import { projectMigrationReady } from "../project/projectMigrationGate.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import { processWatchedSourceChanges } from "./basicProcessing.js";
import type { SourceRegistrationOptions } from "../capabilities/managedSourceIdentities.js";
import { capabilityMessage } from "../ui/capabilityMessages.js";

export interface SourceReconciliationState {
  timer?: ReturnType<typeof setTimeout>;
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

export function scheduleSourceReconciliation(
  sourceUri: vscode.Uri,
  change: SourceWatcherChange,
  provider: SourceReconciliationRefresher,
  state: SourceReconciliationState,
): void {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root || state.disposed) {
    return;
  }
  const relativePath = vscode.workspace.asRelativePath(sourceUri, false).replace(/\\/g, "/");
  if (!(relativePath === "sources" || relativePath.startsWith("sources/"))) {
    return;
  }
  state.pending.set(relativePath, change);
  if (state.timer) {
    clearTimeout(state.timer);
  }
  state.timer = setTimeout(() => {
    state.timer = undefined;
    const changes = new Map(state.pending);
    state.pending.clear();
    state.queuedRuns = (state.queuedRuns ?? 0) + 1;
    state.run = state.run
      .then(() => runSourceReconciliation(root, provider, state, changes))
      .catch((error) => reportSourceReconciliationError(error))
      .finally(() => { state.queuedRuns = state.queuedRuns! - 1; });
  }, 750);
}

async function runSourceReconciliation(
  root: vscode.Uri,
  provider: SourceReconciliationRefresher,
  state: SourceReconciliationState,
  changes: ReadonlyMap<string, SourceWatcherChange>,
): Promise<void> {
  if (state.disposed || !await pathExists(path.join(root.fsPath, ".editorlm", "PROJECT_MAP.md"))) {
    return;
  }
  if (!await projectMigrationReady(root.fsPath)) return;
  // Events are hints only. A settled snapshot avoids choosing a different
  // identity when the OS reports create before delete for the same rename.
  state.missingSince ??= new Map();
  await processWatchedSourceChanges(root.fsPath, changes, { missingSince: state.missingSince, now: Date.now(), graceMs: 60_000 }, state.registrationOptions);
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
  if (state.timer) clearTimeout(state.timer);
  if (state.absenceTimer) clearTimeout(state.absenceTimer);
}

export function reportSourceReconciliationError(error: unknown): void {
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
