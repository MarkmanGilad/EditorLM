import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as vscode from "vscode";
import { direction, getInterfaceLocale, message } from "../ui/interfaceLocale.js";
import { tagDisplayPath } from "./tagMessages.js";
import { tagPanelLanguages, tagPanelMessages } from "./tagPanelMessages.js";
import { passageSearchKey, tagSearchKey, type PanelAction, type PanelFocus, type PanelHost,
  type PanelState, type TagView } from "./panelContract.js";

const viewId = "editorlm.tags";

// The editor still checks every document. Only skip sending unchanged passage rows
// to the same visible panel. The complete new state stays authoritative for actions.
function passageUpdate(previous: PanelState | undefined, next: PanelState, base: number | undefined) {
  if (!previous || base === undefined || previous.error || next.error || previous.scopeId !== next.scopeId ||
      previous.locale !== next.locale || next.passages.length < 512) return;
  const before = previous.passages, after = next.passages;
  const limit = Math.min(before.length, after.length);
  let head = 0, tail = 0;
  while (head < limit && isDeepStrictEqual(before[head], after[head])) head++;
  while (head + tail < limit && isDeepStrictEqual(before[before.length - 1 - tail], after[after.length - 1 - tail])) tail++;
  if (2 * (head + tail) < after.length) return;
  return { type: "passageUpdate", base, head, tail, state: { ...next, passages: after.slice(head, after.length - tail) } };
}

function viewHtml(webview: vscode.Webview, folder: vscode.Uri): string {
  const locale = getInterfaceLocale();
  const nonce = randomBytes(24).toString("hex");
  const asset = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(folder, file)).toString();
  // Both normalizers are pure, self-contained functions shared with the native picker.
  // Project data only crosses postMessage, never HTML, JS, resource URLs or command URIs.
  return `<!doctype html>
<html lang="${locale}" dir="${direction(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${asset("panel.css")}"></head>
<body>
<div id="notice" role="alert"></div>
<main id="panel" aria-busy="true"></main>
<div id="live" class="sr" role="status" aria-live="polite" aria-atomic="true"></div>
<script nonce="${nonce}">const panelLanguages = ${tagPanelLanguages()};
const pathTitle = ${tagDisplayPath.toString()};
const nameKey = ${tagSearchKey.toString()}, contentKey = ${passageSearchKey.toString()};</script>
<script nonce="${nonce}" src="${asset("results.js")}"></script>
<script nonce="${nonce}" src="${asset("rows.js")}"></script>
<script nonce="${nonce}" src="${asset("toolbar.js")}"></script>
<script nonce="${nonce}" src="${asset("panel.js")}"></script>
</body></html>`;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Rebuild the action from known identifiers in the last projection. Never
// dispatch the message itself or trust the webview's disabled controls.
function parseAction(input: unknown, state: PanelState): PanelAction | undefined {
  if (!record(input)) return;
  const {type, id, ids} = input;
  const fields = Object.keys(input).length;
  const single = typeof id === "string" && fields === 2;
  const documents = new Map(state.documents.map(doc => [doc.id, doc]));
  const passages = new Map(state.passages.map(p => [p.id, p]));
  const available = (key: string) => {
    const row = passages.get(key);
    const doc = row && documents.get(row.documentId);
    return doc && !doc.issue ? row : undefined;
  };
  switch (type) {
    case "refresh": case "restore": case "backups": case "help":
      return fields === 1 ? {type} : undefined;
  }
  if (state.error) return;
  switch (type) {
    case "quickTag": case "undo": case "redo": case "toggleHighlights": case "export": case "purgeProject":
      if (fields !== 1 || type === "quickTag" && !state.quickTagName ||
          type === "undo" && !state.canUndo || type === "redo" && !state.canRedo) return;
      return {type};
    case "editTag": case "deleteTag":
      return single && state.tags.some(tag => tag.id === id) ? {type, id} : undefined;
    case "openDocument": case "purgeDocument":
      return single && documents.has(id) ? {type, id} : undefined;
    case "deletePassage": case "purgePassage": case "note": case "open": case "original":
    case "copy": case "approve": case "reselect": {
      if (!single) return;
      const row = available(id);
      if (!row) return;
      if (type === "approve" && !row.review?.candidate || type === "reselect" && !row.review) return;
      if ((type === "open" || type === "original" || type === "copy") && row.review) return;
      if (type === "copy" && row.kind === "uncertain") return;
      if (type === "original" && !("canOpenOriginal" in row && row.canOpenOriginal === true)) return;
      return {type, id};
    }
    case "tagPassages": case "untagPassages": case "tagDocuments": case "untagDocuments": {
      const docs = type === "tagDocuments" || type === "untagDocuments";
      if (fields !== 2 || !Array.isArray(ids) || !ids.length || ids.length > (docs ? documents.size : passages.size)) return;
      const checked = new Set<string>();
      for (const key of ids) {
        if (typeof key !== "string" || checked.has(key)) return;
        if (docs) {
          if (!documents.has(key)) return;
        } else {
          const row = available(key);
          if (!row || row.review) return;
        }
        checked.add(key);
      }
      return {type, ids: [...checked]};
    }
  }
}

export function createTagView(context: vscode.ExtensionContext, host: PanelHost): TagView {
  const folder = vscode.Uri.joinPath(context.extensionUri, "resources", "tagging");
  let view: vscode.WebviewView | undefined, last: PanelState | undefined;
  let pendingFocus: PanelFocus | undefined;
  let pendingResult: {type:"result"; status:"done"|"cancelled"|"failed"|"stale"; token?:string} | undefined;
  let generation = 0, ready = false, disposed = false;
  let running: PanelState | undefined;
  let previousScope: unknown;
  let delivered: number | undefined;
  let handles: vscode.Disposable[] = [];
  const release = () => {
    generation++;
    ready = false;
    delivered = undefined;
    running = previousScope = undefined;
    pendingResult = undefined;
    view = last = undefined;
    for (const item of handles.splice(0)) item.dispose();
  };
  async function post(current: vscode.WebviewView, message: unknown) {
    if (current !== view || !current.visible) return false;
    // Disposal can race the editor's asynchronous transport.
    try { return await current.webview.postMessage(message); }
    catch { return false; }
  }
  // The workbench can hide this retained webview while the user is in a
  // native picker. Acknowledge the operation once it can receive messages.
  async function sendResult(current: vscode.WebviewView) {
    if (current !== view || !pendingResult || !current.visible) return;
    const message = pendingResult;
    pendingResult = undefined;
    const scope = previousScope;
    const sent = await post(current,message);
    if (!sent && view === current && scope === previousScope) pendingResult ??= message;
  }
  async function refresh() {
    const current = view;
    if (disposed || !ready || !current || !current.visible) return;
    const ticket = ++generation;
    try {
      const state = await host.state();
      if (generation !== ticket || current !== view) return;
      current.title = message(tagPanelMessages, state.locale, "title");
      const scope = "scopeId" in state ? state.scopeId : undefined;
      if (scope !== previousScope) {
        // Never acknowledge an old project's operation in the new project.
        previousScope = scope;
        running = pendingResult = undefined;
      }
      if (pendingResult) await sendResult(current);
      if (generation !== ticket || current !== view) return;
      const focus = pendingFocus;
      const update = passageUpdate(last, state, delivered) ?? {type:"state", state};
      delivered = undefined;
      last = state;
      const sent = await post(current,{...update, sequence:ticket, focus});
      if (sent && generation === ticket && view === current) {
        if (current.visible) delivered = ticket;
        if (focus === pendingFocus) pendingFocus = undefined;
      }
    } catch {
      if (generation !== ticket || current !== view) return;
      last = undefined;
      delivered = undefined;
      const locale = getInterfaceLocale();
      current.title = message(tagPanelMessages, locale, "title");
      await post(current,{type:"unavailable", locale});
    }
  }
  async function receive(current: vscode.WebviewView, data: unknown) {
    if (disposed || current !== view || !record(data)) return;
    if (data.type === "ready" && Object.keys(data).length === 1 && !ready) {
      ready = true;
      return refresh();
    }
    if (!ready) return;
    if (data.type === "resync" && current.visible && Object.keys(data).length === 1) {
      delivered = undefined;
      last = undefined;
      return refresh();
    }
    if (data.type === "retry" && !last && Object.keys(data).length === 1) return refresh();
    if (data.type !== "perform" || Object.keys(data).length !== 3 || running) return;
    const action = current.visible && last && data.token === last.token && parseAction(data.action, last);
    if (!action || !last) {
      pendingResult = {type:"result",status:"stale"};
      return refresh();
    }
    const submitted = running = last;
    const beforeAction = generation;
    const token = submitted.token;
    let status: "done" | "cancelled" | "failed";
    try {
      status = await host.perform(action, token) ? "done" : "cancelled";
    } catch {
      status = "failed";
    }
    if (disposed || current !== view || submitted !== running) return;
    running = undefined;
    pendingResult = {type:"result",status,token};
    await sendResult(current);
    // A successful write can start its own projection using the source verification
    // from this save. A second request would discard it and reread every source.
    if (current !== view || (status !== "failed" && generation !== beforeAction)) return;
    if (status === "failed" || action.type === "refresh" ||
        status === "done" && !["open", "openDocument", "original", "copy", "backups", "export", "help"].includes(action.type)) {
      await refresh();
    }
  }

  const registration = vscode.window.registerWebviewViewProvider(viewId, {
    resolveWebviewView(current) {
      release();
      view = current;
      current.title = message(tagPanelMessages, getInterfaceLocale(), "title");
      const webview = current.webview;
      webview.options = {enableScripts:true, enableCommandUris:false, localResourceRoots:[folder]};
      handles.push(current.onDidDispose(release),
        current.onDidChangeVisibility(() => { delivered = undefined; if (current.visible) void refresh(); else generation++; }),
        webview.onDidReceiveMessage(data => void receive(current, data)));
      webview.html = viewHtml(webview, folder);
    },
  }, {webviewOptions:{retainContextWhenHidden:true}});
  return {
    refresh() {
      if (view && !view.visible) view.title = message(tagPanelMessages, getInterfaceLocale(), "title");
      void refresh();
    },
    async show(focus) {
      if (disposed) return;
      pendingFocus = focus;
      await vscode.commands.executeCommand(viewId + ".focus");
      if (!disposed && pendingFocus === focus) await refresh();
    },
    dispose() {
      disposed = true;
      pendingFocus = undefined;
      // A retained Explorer view can outlive the provider after a project is
      // closed, restored or locked. Clear its content even if it is hidden.
      try { if (view) view.webview.html = ""; } catch { /* Already closed. */ }
      release();
      registration.dispose();
    }
  };
}
