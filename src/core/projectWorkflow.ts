export const defaultProjectFolders = [
  "sources",
  ".editorlm",
  ".editorlm/excluded",
  ".editorlm/knowledge/corpus",
  ".editorlm/processed",
  ".editorlm/skills/defaults",
  ".editorlm/skills/user",
  ".editorlm/state",
  ".editorlm/tools",
  ".vscode",
] as const;

export interface WorkflowSnapshot {
  initialized: boolean;
  projectSubject?: ProjectSubjectState;
  sourceProcessing?: "complete";
}

export type ProjectSubjectState = "missing" | "draft" | "agreed";

export type WorkflowStep = "initialize-project" | "define-subject" | "assess-processing" | "review-evidence";

export interface WorkflowState {
  nextStep: WorkflowStep;
  message: string;
}

export interface PrimaryWorkflowAction {
  command: "editorlm.openSetup";
  label: string;
}

export function getWorkflowState(snapshot: WorkflowSnapshot): WorkflowState {
  if (!snapshot.initialized) {
    return {
      nextStep: "initialize-project",
      message: "Select Set Up EditorLM Project to create the project shell in this folder.",
    };
  }

  if (snapshot.projectSubject === "agreed") {
    if (snapshot.sourceProcessing === "complete") {
      return { nextStep: "review-evidence", message: "Review the evidence gaps with Codex before planning or drafting." };
    }
    return {
      nextStep: "assess-processing",
      message: "Add sources to sources/ using Windows File Explorer or VS Code Explorer. Then, in Codex, type Assess Source Processing.",
    };
  }

  if (snapshot.projectSubject === "draft") {
    return {
      nextStep: "define-subject",
      message: "Continue the Project Subject with Codex, then review and agree it.",
    };
  }

  return {
    nextStep: "define-subject",
    message: "In Codex, type Start Project Definition before processing sources.",
  };
}

export function isProjectSubjectAgreed(markdown: string): boolean {
  const frontmatter = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return Boolean(frontmatter && /^editorlm_project_subject:\s*agreed\s*$/im.test(frontmatter[1]));
}

export function getPrimaryWorkflowAction(snapshot: WorkflowSnapshot): PrimaryWorkflowAction | undefined {
  if (!snapshot.initialized) {
    return { command: "editorlm.openSetup", label: "Set Up EditorLM Project" };
  }
  return undefined;
}
