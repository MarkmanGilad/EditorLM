// Register only the local, payload-free readiness check on Windows.
(globalThis.vscode?.process?.env?.EDITORLM_DESKTOP_WAIT_CHAT === "1" &&
  this._register(Ke.registerCommand("_editorlm.waitForAssistantView", (_services, host) =>
    editorlmAssistantViews.wait(host)))),
// Use the native relaunch path. The current component directory was added
// by the gate. Let the next process select its own verified directory.
EDITORLM_NATIVE_IPC.on("vscode:editorlmRestartForComponents", async (_event, folder, multiple, restartWarning) => {
  try {
    const removeArgs = folder ? ["--builtin-extensions-dir", folder] : [];
    // A positional project overrides session restore, even on native relaunch.
    // Use the editor's parsed arguments. Never remove an option value, a file
    // or a different project, or change the user's normal startup preferences.
    if (multiple) {
      const args = this.nativeEnvironmentService.args;
      const input = args._?.length === 1 && args._[0];
      const workspace = this.contextService.getWorkspace();
      const project = workspace.configuration ?? workspace.folders[0]?.uri;
      // The URI lowercases a Windows drive letter. Preserve the original
      // command line spelling for removeArgs, including case-sensitive names.
      const drive = path => path.replace(/^[A-Z]:[\\/]/, prefix => prefix.toLowerCase());
      if (project?.scheme === "file" && input && drive(input) === drive(project.fsPath) &&
          !Object.values(args).includes(input)) removeArgs.push(input);
    }
    await this.nativeHostService.relaunch(removeArgs.length ? {removeArgs} : {});
  } catch {
    this.notificationService.warn(restartWarning || "Could not restart. Close all EditorLM windows and reopen the app.");
  }
}),
// Inserted in the pinned workbench's native IPC listener registration.
// The receiver is the workbench controller with the upstream editor services.
EDITORLM_NATIVE_IPC.on("vscode:editorlmSaveBeforeLock", async (_event, request) => {
  let saved = false;
  try {
    const options = { reason: 1, includeUntitled: true };
    // A Markdown preview and its text editor can both advertise the same dirty
    // file. Concurrent saves of that one working copy can report a failure
    // even after it reached disk. Save those text inputs once before Save All.
    const open = this.editorService.getEditors(1);
    const previews = new Set(open.filter(({editor}) =>
      editor.editorId === 'vscode.markdown.preview.editor' && editor.resource?.scheme === 'file' && editor.isDirty()
    ).map(({editor}) => editor.resource.toString()));
    const text = open.filter(({editor}) =>
      editor.editorId === 'default' && editor.resource?.scheme === 'file' &&
      previews.has(editor.resource.toString()) && editor.isDirty()
    );
    if (text.length && !(await this.editorService.save(text, options)).success) return;
    const result = await this.editorService.saveAll(options);
    saved = result.success && !this.workingCopyService.hasDirty;
  } catch { /* Keep the working copy open for another attempt. */ } finally {
    EDITORLM_NATIVE_IPC.send("vscode:editorlmSavedBeforeLock", request, saved);
  }
}),
