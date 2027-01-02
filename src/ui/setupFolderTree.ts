import { setupText, type SetupMessageKey } from "./setupMessages.js";

/** Display only the Documents-relative path; actual selections retain absolute paths. */
export function displaySetupLocation(value: string, documentsRoot: string): string {
  if (!value || !documentsRoot) return "";
  const normalize = (part: string) => part.replace(/\\/g, "/").replace(/\/$/, "");
  const root = normalize(documentsRoot), selected = normalize(value);
  if (selected === root) return "Documents";
  if (!selected.startsWith(root + "/")) return "";
  return "Documents / " + selected.slice(root.length + 1).split("/").join(" / ");
}

export const setupFolderTreeCss = `
 .folder-picker{border:1px solid var(--vscode-widget-border,#777);border-radius:8px;margin-top:12px;overflow:hidden}
 .folder-picker-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px;background:var(--vscode-sideBar-background,#202020)}
 .folder-picker-bar button{min-height:32px;padding:5px 10px;font-size:13px}.folder-picker-bar .close-tree{margin-inline-start:auto}
 .folder-tree{max-height:300px;min-height:150px;overflow:auto;padding:8px}.folder-tree ul{list-style:none;padding:0;margin:0}.folder-tree ul ul{padding-inline-start:20px}
 .folder-tree .folder-row{display:flex;width:100%;align-items:center;gap:8px;min-height:32px;border:0;border-radius:3px;padding:5px 8px;text-align:start;background:transparent;color:inherit;font-weight:400}
 .folder-tree .folder-row:hover{background:var(--vscode-list-hoverBackground,#333)}
 .folder-tree .folder-row[aria-selected=true]{background:#006fc4;color:#fff}
 .folder-row .folder-arrow{width:16px;flex-shrink:0;text-align:center}.folder-row .folder-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 .folder-create{display:flex;gap:8px;padding:10px;align-items:center}.folder-create input{min-width:0;flex:1;background:var(--vscode-input-background,#292929);color:var(--vscode-input-foreground,#eee)}
 .folder-picker .folder-status{margin:0;padding:8px 12px;font-size:13px}.folder-picker .folder-status:empty{display:none}
`;

export function setupFolderTreeHtml(locale: string): string {
  const t = (key: SetupMessageKey) => setupText(locale, key);
  return `<div id="folder-picker" class="folder-picker" hidden>
  <div class="folder-picker-bar"><button type="button" class="secondary" id="folder-create">＋ ${t("newFolder")}</button><button type="button" class="secondary" id="folder-delete" title="${t("deleteEmpty")}">${t("deleteFolder")}</button><button type="button" class="secondary close-tree" id="folder-close">${t("close")}</button></div>
  <div id="folder-tree" class="folder-tree" aria-label="${t("pickFolder")}"></div>
  <div id="folder-create-row" class="folder-create" hidden><input id="folder-new-name" dir="auto" maxlength="200" aria-label="${t("newFolderName")}" placeholder="${t("newFolderName")}"><button type="button" id="folder-create-save">${t("create")}</button><button type="button" class="secondary" id="folder-create-cancel">${t("cancel")}</button></div>
  <p id="folder-tree-status" class="folder-status" role="status" aria-live="polite"></p></div>`;
}

export function folderTreeText(locale: string) {
  return {
    loading: setupText(locale, "loading"), selectAvailable: setupText(locale, "selectAvailable"),
    folderSelected: setupText(locale, "folderSelected"), selectForProject: setupText(locale, "selectForProject"),
  };
}

/** Serialized into the existing nonce-protected setup webview. Folder names are text only. */
export function mountSetupFolderTree(doc: any, win: any, post: (message: any) => void, rtl: boolean, labels: ReturnType<typeof folderTreeText>): void {
  const el = (id: string) => doc.getElementById(id);
  const host = el("folder-picker"); if (!host) return;
  const tree = el("folder-tree"), status = el("folder-tree-status"), branches = new Map<string, any>(), expanded = new Set<string>();
  let selected = "", root = "", pending = false, request = 0;
  const mode = () => el("folder-mode").value;
  const controls = () => {
    const branch = branches.get(selected);
    el("folder-create").disabled = pending || !branch?.canCreate;
    el("folder-delete").disabled = pending || !branch?.canDelete;
    el("folder-create-save").disabled = pending;
    el("folder-mode").disabled = pending;
    tree.setAttribute("aria-busy", String(pending));
  };
  const send = (action: string, path?: string, name?: string) => {
    if (pending) return;
    pending = true; status.textContent = labels.loading; controls();
    post({ action, path, name, folderMode: mode(), requestId: ++request });
  };
  const draw = () => {
    tree.replaceChildren(); const list = doc.createElement("ul"); list.setAttribute("role", "tree"); tree.appendChild(list);
    const add = (parent: any, item: any, level: number) => {
      const known = branches.get(item.path), open = expanded.has(item.path);
      const li = doc.createElement("li");li.setAttribute("role", "none");parent.appendChild(li);
      const row = doc.createElement("button");row.type = "button";row.className = "folder-row";row.dataset.path = item.path;
      row.setAttribute("role", "treeitem");row.setAttribute("aria-level", String(level));row.setAttribute("aria-selected", String(item.path === selected));
      row.tabIndex = item.path === selected ? 0 : -1;
      if (!known || known.children.length) row.setAttribute("aria-expanded", String(open));
      const arrow = doc.createElement("span");arrow.className = "folder-arrow";arrow.textContent = !known || known.children.length ? open ? "▾" : rtl ? "◂" : "▸" : "";
      arrow.setAttribute("aria-hidden", "true");row.appendChild(arrow);
      const label = doc.createElement("span");label.className = "folder-label";label.textContent = "📁 " + (item.path === root ? "Documents" : item.name);label.dir = "auto";row.appendChild(label);
      row.onclick = () => { if (!pending) { expanded.add(item.path); send("selectSetupLocation", item.path); } };
      arrow.onclick = (event: any) => { event.stopPropagation(); if (pending) return; if (open) { expanded.delete(item.path);draw(); } else { expanded.add(item.path);send("browseSetupLocation", item.path); } };
      row.onkeydown = (event: any) => {
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault(); const rows = [...tree.querySelectorAll(".folder-row")];const index = rows.indexOf(row);
          rows[event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
        } else if (event.key === (rtl ? "ArrowLeft" : "ArrowRight") && !open) { event.preventDefault();arrow.onclick(event); }
        else if (event.key === (rtl ? "ArrowRight" : "ArrowLeft") && open) { event.preventDefault();arrow.onclick(event); }
      };
      li.appendChild(row);
      if (open && known?.children.length) { const group = doc.createElement("ul");group.setAttribute("role", "group");li.appendChild(group);for (const child of known.children) add(group, child, level + 1); }
    };
    if (branches.has(root)) add(list, branches.get(root), 1);
    controls();
  };
  el("choose-location").onclick = () => { host.hidden = false;send("openSetupLocations"); };
  el("folder-close").onclick = () => { if (!pending) { host.hidden = true;el("choose-location").focus(); } };
  el("folder-mode").addEventListener("change", () => { if (!host.hidden) send("openSetupLocations"); });
  el("folder-create").onclick = () => { el("folder-create-row").hidden = false;el("folder-new-name").value = "";el("folder-new-name").focus(); };
  el("folder-create-cancel").onclick = () => { el("folder-create-row").hidden = true; };
  el("folder-create-save").onclick = () => { const name = el("folder-new-name").value.trim();if (name) send("createSetupLocation", selected, name); };
  el("folder-new-name").addEventListener("keydown", (event: any) => { if (event.key === "Enter") { event.preventDefault();event.stopPropagation();el("folder-create-save").onclick(); } });
  el("folder-delete").onclick = () => { if (branches.get(selected)?.canDelete) send("deleteSetupLocation", selected); };
  doc.querySelector("form").addEventListener("submit", (event: any) => {
    if (pending || selected && !branches.get(selected)?.canSelect) { event.preventDefault();event.stopImmediatePropagation();host.hidden = false;status.textContent = labels.selectAvailable; }
  }, true);
  win.addEventListener("message", (event: any) => {
    const data = event.data.folderTree;if (!data || data.requestId !== request) return;
    pending = false;
    if (data.error) { status.textContent = data.error;controls();return; }
    if (data.reset) { branches.clear();expanded.clear(); }
    if (data.removed) { branches.delete(data.removed);expanded.delete(data.removed); }
    for (const branch of data.branches) branches.set(branch.path, branch);
    root = data.branches[0].path;selected = data.selected;for (const branch of data.branches) expanded.add(branch.path);
    el("folder-create-row").hidden = true;
    status.textContent = branches.get(selected)?.canSelect ? labels.folderSelected : labels.selectForProject;
    draw();
  });
}
