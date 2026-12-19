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
