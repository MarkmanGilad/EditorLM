export const defaultProjectFolders = [
  "sources",
  "work",
  ".editorlm",
  "sources/excluded",
  ".editorlm/knowledge/corpus",
  ".editorlm/processed",
  "user Skills",
  ".editorlm/state",
  ".editorlm/templates/defaults",
  ".editorlm/tmp",
  ".editorlm/tools",
  ".agents/skills",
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
