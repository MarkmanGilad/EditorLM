export const editorLmFileExclusionKeys = [
  "**/.editorlm",
  "**/.vscode",
  "**/AGENTS.md",
  "**/.gitignore",
  "**/.agents/skills/editorlm-*",
  "**/.claude/skills/editorlm-*",
  ".mcp.json",
  "CLAUDE.md",
] as const;

export const editorLmReadOnlyKeys = [
  "AGENTS.md",
  ".editorlm/PROJECT_MAP.md",
  ".agents/skills/editorlm-*",
  ".agents/skills/editorlm-*/**",
  "CLAUDE.md",
  ".claude/skills/editorlm-*",
  ".claude/skills/editorlm-*/**",
  ".editorlm/tools",
  ".editorlm/tools/**",
  ".editorlm/templates/defaults",
  ".editorlm/templates/defaults/**",
  ".editorlm/law",
  ".editorlm/law/**",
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

export function applyEditorLmReadOnlyProtection(
  current: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const updated = { ...current };
  for (const key of editorLmReadOnlyKeys) updated[key] = true;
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
