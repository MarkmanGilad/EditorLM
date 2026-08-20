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
  sourcesPresent?: boolean;
  projectSubject?: ProjectSubjectState;
  sourceProcessing?: "complete";
}

export type ProjectSubjectState = "missing" | "draft" | "agreed";

export type WorkflowStep = "initialize-project" | "add-sources" | "define-subject" | "assess-processing" | "review-evidence";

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

  if (!snapshot.sourcesPresent) {
    return {
      nextStep: "add-sources",
      message: "Add source documents under sources/. EditorLM will register supported files locally and warn about likely misplaced sources.",
    };
  }

  if (snapshot.projectSubject === "agreed") {
    if (snapshot.sourceProcessing === "complete") {
      return { nextStep: "review-evidence", message: "Review the evidence gaps with Codex before planning or drafting." };
    }
    return {
      nextStep: "assess-processing",
      message: "The sources are registered and the Project Subject is agreed. In Codex, type Assess Source Processing so processing can be scoped to the subject.",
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
    message: "The sources are registered. In Codex, type Start Project Definition so the subject can guide later source processing.",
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
