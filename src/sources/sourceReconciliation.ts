import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import { processBasicSourcePath, removeBasicSourcePath } from "./basicProcessing.js";
import type { SourceRegistrationOptions } from "../capabilities/managedSourceIdentities.js";

export interface SourceReconciliationState {
  timer?: ReturnType<typeof setTimeout>;
  run: Promise<void>;
  pending: Map<string, SourceWatcherChange>;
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
  if (!root) {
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
    const pending = [...state.pending.entries()];
    state.pending.clear();
    state.run = state.run
      .then(() => runSourceReconciliation(root, pending, provider, state.registrationOptions))
      .catch((error) => reportSourceReconciliationError(error));
  }, 750);
}

async function runSourceReconciliation(
  root: vscode.Uri,
  pending: ReadonlyArray<readonly [string, SourceWatcherChange]>,
  provider: SourceReconciliationRefresher,
  options?: SourceRegistrationOptions,
): Promise<void> {
  if (!await pathExists(path.join(root.fsPath, "AGENTS.md"))) {
    return;
  }
  for (const [relativePath, change] of pending) {
    if (change === "remove") {
      await removeBasicSourcePath(root.fsPath, relativePath);
    } else {
      await processBasicSourcePath(root.fsPath, relativePath, options);
    }
  }
  provider.refresh();
}

export function reportSourceReconciliationError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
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
