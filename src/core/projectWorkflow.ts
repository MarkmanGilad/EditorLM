export const defaultProjectFolders = [
  "sources",
  "work",
  ".editorlm",
  ".editorlm/excluded",
  ".editorlm/knowledge/corpus",
  ".editorlm/law/impairment-schedule",
  ".editorlm/processed",
  ".editorlm/skills/defaults",
  ".editorlm/skills/user",
  ".editorlm/state",
  ".editorlm/templates/defaults",
  ".editorlm/tmp",
  ".editorlm/tools",
  ".vscode",
] as const;

export interface InitializationSnapshot {
  initialized: boolean;
}

export interface PrimaryInitializationAction {
  command: "editorlm.openSetup";
  label: string;
}

export function getPrimaryInitializationAction(snapshot: InitializationSnapshot): PrimaryInitializationAction | undefined {
  if (!snapshot.initialized) {
    return { command: "editorlm.openSetup", label: "Set Up EditorLM Project" };
  }
  return undefined;
}
