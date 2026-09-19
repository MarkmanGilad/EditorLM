import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import { processExistingBasicTextSources } from "./basicProcessing.js";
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
    state.pending.clear();
    state.run = state.run
      .then(() => runSourceReconciliation(root, provider, state.registrationOptions))
      .catch((error) => reportSourceReconciliationError(error));
  }, 60_000);
}

async function runSourceReconciliation(
  root: vscode.Uri,
  provider: SourceReconciliationRefresher,
  options?: SourceRegistrationOptions,
): Promise<void> {
  if (!await pathExists(path.join(root.fsPath, "AGENTS.md"))) {
    return;
  }
  // Events are hints only. A settled snapshot avoids choosing a different
  // identity when the OS reports create before delete for the same rename.
  await processExistingBasicTextSources(root.fsPath, options);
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
