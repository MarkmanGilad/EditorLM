export const editorLmFileExclusionKeys = [
  "**/.editorlm",
  "**/.vscode",
  "**/AGENTS.md",
  "**/.gitignore",
  "**/.agents/skills/editorlm-*",
] as const;

export type ProjectFileVisibilityMode = "clean" | "show-editorlm";
export type FilesExcludeSetting = Readonly<Record<string, unknown>>;

export interface ProjectFileVisibilityState {
  mode: ProjectFileVisibilityMode;
  limitedByOtherSettings: boolean;
}

export function applyProjectFileVisibility(
  current: FilesExcludeSetting | undefined,
  mode: ProjectFileVisibilityMode,
): Record<string, unknown> {
  const updated = { ...current };
  for (const key of editorLmFileExclusionKeys) {
    if (mode === "clean") {
      updated[key] = true;
    } else {
      delete updated[key];
    }
  }
  return updated;
}

export function getProjectFileVisibilityState(
  workspaceLocal: FilesExcludeSetting | undefined,
  effective: FilesExcludeSetting | undefined = workspaceLocal,
): ProjectFileVisibilityState {
  const clean = editorLmFileExclusionKeys.every((key) => workspaceLocal?.[key] === true);
  return {
    mode: clean ? "clean" : "show-editorlm",
    limitedByOtherSettings: !clean && editorLmFileExclusionKeys.some((key) => effective?.[key] === true),
  };
}
