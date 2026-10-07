export const editorLmProfileName = "EditorLM";

export function getEditorLmOpenFolderCommand<T>(folder: T, preserveProfile = false): {
  command: "vscode.openFolder";
  folder: T;
  options: {
    forceReuseWindow: true;
    forceProfile?: typeof editorLmProfileName;
  };
} {
  return {
    command: "vscode.openFolder",
    folder,
    options: {
      forceReuseWindow: true,
      ...(preserveProfile ? {} : { forceProfile: editorLmProfileName }),
    },
  };
}
