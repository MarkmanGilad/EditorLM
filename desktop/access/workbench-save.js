// This registration is inside the pinned workbench's native controller.
// Signal only a restored, initialized project. The main process still owns
// admission and the extension still owns workspace setup and trust.
(() => {
  if (!globalThis.vscode?.process?.env?.EDITORLM_DESKTOP_RESUME_AGENT) return;
  let interacted = false, finish;
  this._register(Ke.registerCommand("_editorlm.keepStartupFocus", () => interacted));
  EDITORLM_NATIVE_IPC.on("vscode:editorlmResuming", (_event, opening) => {
    finish?.();
    if (!opening) return;
    const events = new AbortController();
    // Only a boolean, never a key, pointer location or document value.
    const keepFocus = () => { interacted = true; events.abort(); };
    const options = {capture:true, signal:events.signal};
    globalThis.addEventListener("pointerdown", keepFocus, options);
    globalThis.addEventListener("keydown", keepFocus, options);
    const untilReady = new Promise(resolve => {
      const timer = setTimeout(() => finish?.(), 120000);
      finish = () => { finish = undefined; clearTimeout(timer); events.abort(); resolve(); };
    });
    const title = globalThis.document?.documentElement.lang === "he" ? "פותחים את חלון השיחה…" : "Opening assistant…";
    void this.progressService.withProgress({location:10, title}, () => untilReady).catch(() => finish?.());
  });
  this.lifecycleService.when(3).then(async () => {
    const folder = () => {
      const folders = this.contextService.getWorkspace().folders;
      return folders.length === 1 ? folders[0].uri : undefined;
    };
    const uri = folder();
    if (uri?.scheme !== "file" || uri.authority) return;
    const marker = uri.with({path:uri.path.replace(/\/$/, "") + "/.editorlm/PROJECT_MAP.md"});
    if (await this.fileService.exists(marker) && folder()?.toString() === uri.toString())
      EDITORLM_NATIVE_IPC.send("vscode:editorlmFolderRestored");
  }).catch(() => { /* Normal workspace-ready still reveals the editor. */ });
})(),
// Use the native relaunch path. The current component directory was added
// by the gate. Let the next process select its own verified directory.
EDITORLM_NATIVE_IPC.on("vscode:editorlmRestartForComponents", async (_event, folder, multiple) => {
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
    this.notificationService.warn("לא ניתן להפעיל מחדש. יש לסגור את כל חלונות EditorLM ולפתוח את היישום מחדש.");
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
