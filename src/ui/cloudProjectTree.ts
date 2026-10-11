import * as vscode from "vscode";
import * as path from "node:path";
import { listCloudProjects } from "../project/cloudProjects.js";
import { getInterfaceLocale } from "./interfaceLocale.js";

type ProjectAction = "open" | "rename" | "delete" | "create";
/** A flat native project-folder list; source files remain in the ordinary Explorer. */
export class CloudProjectTree implements vscode.TreeDataProvider<string>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly view: vscode.TreeView<string>;
  private readonly disposables: vscode.Disposable[] = [];
  private lastClick: { name: string; time: number } | undefined;
  private selectionRequest: ((name: string | undefined) => void) | undefined;
  constructor(private readonly documents: string, private readonly home: string,
    private readonly act: (action: ProjectAction, name?: string) => Promise<void>) {
    this.view = vscode.window.createTreeView("editorlm.projects", { treeDataProvider: this, showCollapseAll: false, canSelectMany: false });
    this.disposables.push(this.view, this.changed);
    const register = (id: string, action: (name?: string) => unknown) =>
      this.disposables.push(vscode.commands.registerCommand(id, action));
    for (const action of ["open", "rename", "delete", "create"] as const) {
      const handler = (name?: string) => this.act(action, typeof name === "string" ? name : this.view.selection[0]);
      register(`editorlm.project.${action}`, handler);
      register(`editorlm.project.${action}He`, handler);
    }
    for (const suffix of ["", "He"]) {
      register(`editorlm.project.refresh${suffix}`, () => this.refresh());
      register(`editorlm.project.hide${suffix}`, () => {
        this.finishSelection(undefined);
        return vscode.commands.executeCommand("setContext", "editorlm.projectListVisible", false);
      });
    }
    register("editorlm.project.activate", name => {
      if (!name) return;
      const now = Date.now();
      if (this.lastClick?.name === name && now - this.lastClick.time < 500) {
        this.lastClick = undefined;
        return this.act("open", name);
      }
      this.lastClick = { name, time: now };
    });
    this.refresh();
    void vscode.commands.executeCommand("setContext", "editorlm.projectListVisible", true);
  }
  async show(): Promise<void> {
    this.lastClick = undefined;
    this.refresh();
    await vscode.commands.executeCommand("setContext", "editorlm.projectListVisible", true);
    await vscode.commands.executeCommand("editorlm.projects.focus");
  }
  /** Reuse this Explorer view while the caller retains its setup/account handoff. */
  async choose(): Promise<string | undefined> {
    this.finishSelection(undefined);
    const result = new Promise<string | undefined>(resolve => { this.selectionRequest = resolve; });
    try { await this.show(); }
    catch (error) { this.finishSelection(undefined); throw error; }
    return result;
  }
  finishSelection(name: string | undefined): boolean {
    const resolve = this.selectionRequest;
    if (!resolve) return false;
    this.selectionRequest = undefined;
    this.lastClick = undefined;
    this.refresh();
    resolve(name);
    return true;
  }
  refresh(): void {
    const he = getInterfaceLocale() === "he";
    this.view.title = he ? "פרויקטים" : "Projects";
    this.view.message = this.selectionRequest
      ? he ? "פתח תיקייה בלחיצה כפולה, או צור פרויקט באמצעות כפתור +. לסיום ללא בחירה לחץ ×."
        : "Double-click a folder, or use + to create a project. Use × to cancel."
      : undefined;
    this.changed.fire();
  }
  async getChildren(element?: string): Promise<string[]> {
    return element === undefined ? listCloudProjects(this.documents, this.home) : [];
  }
  getTreeItem(name: string): vscode.TreeItem {
    const label = path.relative(this.home, path.join(this.documents, name));
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.id = name;
    item.contextValue = "editorlmProject";
    item.iconPath = new vscode.ThemeIcon("folder");
    item.tooltip = name;
    if (vscode.workspace.workspaceFolders?.some(folder => folder.uri.fsPath === path.join(this.documents, name)))
      item.description = getInterfaceLocale() === "he" ? "פתוח" : "Open";
    item.command = { command: "editorlm.project.activate", title: "Open project", arguments: [name] };
    return item;
  }
  dispose(): void {
    this.finishSelection(undefined);
    for (const disposable of this.disposables) disposable.dispose();
  }
}
