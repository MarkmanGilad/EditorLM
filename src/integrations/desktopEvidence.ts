import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import { unwatchFile, watch, watchFile } from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { readProjectIdentity } from "../usage/projectIdentity.js";
import { splitDesktopEvidenceQuery } from "./pdfPageNavigation.js";

import { parseMediaRangeQuery } from "../transcription/mediaLink.js";

// Older queued tickets contain only a PDF query.
function unpack(ticket: string) {
  const media = ticket.startsWith("/open-media?");
  const query = media ? ticket.slice("/open-media?".length) : ticket;
  return { ...splitDesktopEvidenceQuery(query, media ? parseMediaRangeQuery : undefined), media };
}

function identity(root?: string) {
  try { return root && readProjectIdentity(root).id; } catch { return undefined; }
}

/** Remember only locally visited folders. No path supplied by a document is opened. */
export function desktopEvidence(context: vscode.ExtensionContext, open: (query: string, media: boolean) => Promise<void>) {
  const folders = vscode.workspace.workspaceFolders;
  const root = folders?.length === 1 ? folders[0]?.uri.fsPath : undefined;
  const directory = path.join(context.globalStorageUri.fsPath, "evidence-links");
  const key = (id: string) => "editorlm.evidence.folder." + id;
  async function dispatch(query: string, media = false) {
    const value = media ? "/open-media?" + query.replace(/^\?/, "") : query;
    const { projectId, evidence } = unpack(value);
    if (!media && value.startsWith("/open-media?")) throw Error("Invalid PDF evidence link.");
    if (identity(root) === projectId) return open(evidence, media);
    let folder = context.globalState.get<string>(key(projectId));
    if (identity(folder) !== projectId) {
      const selection = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true,
        canSelectMany: false, openLabel: "Open cited EditorLM project" });
      if (!selection?.length) return;
      folder = selection[0]!.fsPath;
      if (identity(folder) !== projectId) throw Error("The selected folder is not the cited project.");
    }
    const inbox = path.join(directory, projectId);
    await fs.mkdir(inbox, { recursive: true });
    const ticket = path.join(inbox, randomUUID());
    await fs.writeFile(ticket + ".tmp", value, { flag: "wx", mode: 0o600 });
    await fs.rename(ticket + ".tmp", ticket);
    try { await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(folder!), { forceNewWindow: true }); }
    catch (error) { await fs.rm(ticket, { force: true }); throw error; }
  }
  async function resume() {
    if (!root) return;
    const folderId = identity(root);
    if (!folderId) {
      const creation = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, ".editorlm/project-identity.json"), false, true, true);
      context.subscriptions.push(creation, creation.onDidCreate(() => {
        creation.dispose();
        void resume().catch(error => vscode.window.showErrorMessage(String(error)));
      }));
      return;
    }
    await context.globalState.update(key(folderId), root);
    const inbox = path.join(directory, folderId);
    await fs.mkdir(inbox, { recursive: true });
    const changed = () => { void drain(inbox).catch(error => vscode.window.showErrorMessage(String(error))); };
    if (process.platform === "win32") {
      // fs.watch on an 8.3 directory alias can terminate the extension host
      // in libuv before the error reaches JavaScript (libuv#5010).
      watchFile(inbox, { persistent: false, interval: 650 }, changed);
      context.subscriptions.push({ dispose: () => unwatchFile(inbox, changed) });
    } else {
      const watcher = watch(inbox, (_event, name) => {
        if (name && /^[a-f0-9-]{36}$/.test(name)) changed();
      });
      watcher.on("error", error => { void vscode.window.showErrorMessage(error.message); });
      context.subscriptions.push({ dispose: () => watcher.close() });
    }
    await drain(inbox);
  }
  async function drain(inbox: string) {
    for (const name of await fs.readdir(inbox).catch((): string[] => [])) {
      if (!/^[a-f0-9-]{36}$/.test(name)) continue;
      const ticket = path.join(inbox, name), claimed = ticket + "." + randomUUID();
      try { await fs.rename(ticket, claimed); } catch { continue; }
      try {
        if (Date.now() - (await fs.stat(claimed)).mtimeMs < 600000) {
          const { projectId, evidence, media } = unpack(await fs.readFile(claimed, "utf8"));
          if (projectId === identity(root)) await open(evidence, media);
        }
      } finally { await fs.rm(claimed, { force: true }); }
    }
  }
  return { dispatch, resume };
}
