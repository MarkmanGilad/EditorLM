export const editorLmProfileName = "EditorLM";

export function getEditorLmOpenFolderCommand<T>(folder: T): {
  command: "vscode.openFolder";
  folder: T;
  options: {
    forceReuseWindow: true;
    forceProfile: typeof editorLmProfileName;
  };
} {
  return {
    command: "vscode.openFolder",
    folder,
    options: {
      forceReuseWindow: true,
      forceProfile: editorLmProfileName,
    },
  };
}
