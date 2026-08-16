export const defaultProjectFolders = [
  "sources",
  "excluded",
  "knowledge",
  "planning",
  "draft",
  "skills",
  ".editorlm",
] as const;

export type ProcessScopeId =
  | "new-or-changed"
  | "all"
  | "folder"
  | "selected-files";

export interface ProcessScopeOption {
  id: ProcessScopeId;
  label: string;
  description: string;
  detail: string;
}

export interface WorkflowSnapshot {
  initialized: boolean;
}

export type WorkflowStep = "initialize-project" | "define-subject";

export interface WorkflowState {
  nextStep: WorkflowStep;
  message: string;
}

export function getProcessScopeOptions(): readonly ProcessScopeOption[] {
  return [
    {
      id: "new-or-changed",
      label: "New or changed sources",
      description: "Recommended default",
      detail: "Stage 1–4: preview only; no source processing is available yet.",
    },
    {
      id: "all",
      label: "All sources",
      description: "First full run or intentional rebuild",
      detail: "Stage 1–4: preview only; no source processing is available yet.",
    },
    {
      id: "folder",
      label: "A folder",
      description: "Process one part of the corpus",
      detail: "Stage 1–4: preview only; no source processing is available yet.",
    },
    {
      id: "selected-files",
      label: "Selected files",
      description: "Process particular documents or retries",
      detail: "Stage 1–4: preview only; no source processing is available yet.",
    },
  ];
}

export function getWorkflowState(snapshot: WorkflowSnapshot): WorkflowState {
  if (!snapshot.initialized) {
    return {
      nextStep: "initialize-project",
      message: "Initialize this folder as an EditorLM project.",
    };
  }

  return {
    nextStep: "define-subject",
    message: "Define the Project Subject with Codex before processing sources.",
  };
}
