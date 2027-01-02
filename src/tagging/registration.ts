import * as vscode from "vscode";
import { onInterfaceLocaleChanged } from "../ui/interfaceLocale.js";
import { ProjectTags } from "./host.js";
import { recoverTagPublication } from "./store.js";

export const tagCommands = ["show", "open", "text", "passage", "documents", "quick", "details", "back",
  "preview", "undo", "redo", "toggle"] as const;

function singleRoot() {
  const folders = vscode.workspace.workspaceFolders;
  if (!vscode.workspace.isTrusted || folders?.length !== 1) return;
  const folder = folders[0]!.uri;
  return folder.scheme === "file" ? folder : undefined;
}

/** The Desktop activation gate supplies readiness. No fallback root, account or shell is created here. */
export function registerTagging(context: vscode.ExtensionContext, watcher: vscode.FileSystemWatcher,
    ready: (uri: vscode.Uri) => Promise<boolean>): vscode.Disposable {
  let current: ProjectTags | undefined;
  let disposed = false, generation = 0;
  const enabled = (value: boolean) => vscode.commands.executeCommand("setContext", "editorlm.tagsReady", value);
  function release() {
    current?.dispose();
    current = undefined;
  }
  async function reconcile() {
    const ticket = ++generation;
    const root = singleRoot();
    if (current && current.root !== root?.fsPath) release();
    const authorized = !!root && await ready(root).catch(() => false);
    if (disposed || ticket !== generation || root?.fsPath !== singleRoot()?.fsPath) return;
    if (authorized && root) {
      if (!current) {
        await recoverTagPublication(root.fsPath).catch(() => {}); // A live writer or unavailable DB must not bypass ordinary checks.
        if (disposed || ticket !== generation || root.fsPath !== singleRoot()?.fsPath) return;
        const host: ProjectTags = new ProjectTags(context, root.fsPath,
          () => !disposed && singleRoot()?.fsPath === root.fsPath,
          retired => {
            if (current !== retired || disposed) return;
            current = undefined;
            void enabled(false);
            schedule();
          });
        current = host;
      }
    } else release();
    await enabled(!!current);
  }
  let active = Promise.resolve();
  const schedule = () => {
    if (!disposed) active = reconcile().catch(() => { if (!disposed) { release(); void enabled(false); } });
  };
  function change(uri: vscode.Uri) {
    const relative = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
    if (/^\.editorlm\/(?:PROJECT_MAP\.md|state\/capabilities\.json)$/i.test(relative) ||
        !current && /^\.editorlm(?:\/project-identity\.json)?$/i.test(relative)) schedule();
    current?.invalidate(uri);
  }
  const subscriptions: vscode.Disposable[] = [
    watcher.onDidChange(change), watcher.onDidCreate(change), watcher.onDidDelete(change),
    vscode.workspace.onDidChangeWorkspaceFolders(schedule), vscode.workspace.onDidGrantWorkspaceTrust(schedule),
    vscode.workspace.onDidRenameFiles(({ files }) => {
      const host = current;
      if (host) void host.renamed(files).catch(error => host.warn(error));
    }),
    onInterfaceLocaleChanged(() => current?.refreshLanguage()),
  ];
  for (const name of tagCommands) for (const language of ["", "He"]) {
    subscriptions.push(vscode.commands.registerCommand("editorlm.tags." + name + language,
      async (uri?: vscode.Uri, selected?: readonly vscode.Uri[]) => {
        const submitted = current;
        await active;
        const host = current;
        if (!host || disposed || submitted && submitted !== host) return;
        try { return await host.command(name, uri, selected); }
        catch (error) { host.warn(error); return false; }
      }));
  }
  schedule();
  return new vscode.Disposable(() => {
    disposed = true;
    for (const item of subscriptions) item.dispose();
    release();
    void enabled(false);
  });
}
