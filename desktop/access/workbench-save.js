// Inserted in the pinned workbench's native IPC listener registration.
// The receiver is the workbench controller with the upstream editor services.
EDITORLM_NATIVE_IPC.on("vscode:editorlmSaveBeforeLock", async (_event, request) => {
  let saved = false;
  try {
    const result = await this.editorService.saveAll({ reason: 1, includeUntitled: true });
    saved = result.success && !this.workingCopyService.hasDirty;
  } catch { /* Keep the working copy open for another attempt. */ } finally {
    EDITORLM_NATIVE_IPC.send("vscode:editorlmSavedBeforeLock", request, saved);
  }
}),
