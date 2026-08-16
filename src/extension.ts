import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import {
  getProcessScopeOptions,
  getWorkflowState,
  type ProcessScopeOption,
} from "./core/projectWorkflow.js";
import { codexExtensionId, ensureCodexSidebar } from "./integrations/codexSidebar.js";
import { initializeProject, type ProjectLanguages } from "./project/projectInitializer.js";

const workflowViewId = "editorlm.workflow";

export function activate(context: vscode.ExtensionContext): void {
  const provider = new WorkflowProvider();
  context.subscriptions.push(vscode.window.registerTreeDataProvider(workflowViewId, provider));
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("editorlm.home", new HomeProvider()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.initializeProject", async () => {
      const workspace = getWorkspaceRoot();
      if (!workspace) {
        void vscode.window.showWarningMessage("Open a folder before initializing an EditorLM project.");
        return;
      }

      const languages = await selectLanguages();
      if (!languages) {
        return;
      }

      await initializeProject(workspace.fsPath, languages);
      provider.refresh();
      void vscode.window.showInformationMessage("EditorLM project setup is complete. Define the Project Subject with Codex next.");
    }),
    vscode.commands.registerCommand("editorlm.processSources", async () => {
      const selected = await vscode.window.showQuickPick(getProcessScopeOptions(), {
        title: "EditorLM: Process Sources",
        placeHolder: "Choose the source scope to preview",
      });

      if (!selected) {
        return;
      }

      void vscode.window.showInformationMessage(
        `${selected.label} selected. Source Processing begins in Stage 5; no files were processed.`,
      );
    }),
  );

  void openCodexSidebar();
}

async function openCodexSidebar(): Promise<void> {
  try {
    const result = await ensureCodexSidebar({
      findExtension: () => vscode.extensions.getExtension(codexExtensionId),
      installExtension: async () => {
        await vscode.commands.executeCommand(
          "workbench.extensions.installExtension",
          codexExtensionId,
        );
      },
      openSidebar: async () => {
        await vscode.commands.executeCommand("chatgpt.openSidebar");
      },
    });

    if (result === "installed-and-opened") {
      void vscode.window.showInformationMessage("Codex was installed and opened in the sidebar.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showWarningMessage(
      `EditorLM could not open Codex automatically: ${message}`,
    );
  }
}

class WorkflowProvider implements vscode.TreeDataProvider<WorkflowItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<WorkflowItem | undefined>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  getTreeItem(element: WorkflowItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<WorkflowItem[]> {
    const root = getWorkspaceRoot();
    if (!root) {
      return [new WorkflowItem("Open a folder to start an EditorLM project.", "info")];
    }

    const initialized = await pathExists(path.join(root.fsPath, "AGENTS.md"));
    const state = getWorkflowState({ initialized });

    const items = [
      new WorkflowItem(initialized ? "Project: initialized" : "Project: not initialized", "project"),
      new WorkflowItem(`Next: ${state.message}`, "next"),
    ];

    const processItem = new WorkflowItem("Process Sources", "process");
    processItem.command = {
      command: "editorlm.processSources",
      title: "Process Sources",
    };
    items.push(processItem);
    return items;
  }
}

class WorkflowItem extends vscode.TreeItem {
  constructor(label: string, contextValue: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = contextValue;
  }
}

class HomeProvider implements vscode.TreeDataProvider<WorkflowItem> {
  getTreeItem(element: WorkflowItem): vscode.TreeItem {
    return element;
  }

  getChildren(): WorkflowItem[] {
    return [
      new WorkflowItem("Project status and processing are in EditorLM Workflow under Explorer.", "info"),
    ];
  }
}

function getWorkspaceRoot(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

async function selectLanguages(): Promise<ProjectLanguages | undefined> {
  const conversation = await vscode.window.showInputBox({
    title: "EditorLM: Conversation language",
    prompt: "Language Codex uses to speak with the user",
    value: "English",
    ignoreFocusOut: true,
  });
  if (!conversation) {
    return undefined;
  }

  const artifact = await vscode.window.showInputBox({
    title: "EditorLM: Artifact language",
    prompt: "Language for new or substantially rewritten Markdown artifacts",
    value: "English",
    ignoreFocusOut: true,
  });
  if (!artifact) {
    return undefined;
  }

  return { conversation, artifact };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}
