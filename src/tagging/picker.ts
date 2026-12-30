import * as vscode from "vscode";
import { cleanName, filterTags, orderedTags, type Tag, type TagChoice, type TagState } from "./model.js";
import type { GroupEdit } from "./actions.js";
import { tr } from "./presentation.js";

export const compact = (text: string, size = 96) => {
  const value = text.replace(/\s+/gu, " ").trim().replace(/\$\(/g, "$\u200b(");
  return value.length > size ? value.slice(0, size - 1) + "…" : value;
};

interface Item extends vscode.QuickPickItem {
  choice?: TagChoice;
  action?: "more" | "apply" | "note" | "scope" | "highlight";
}
export interface PickResult { tags: TagChoice[]; memo?: string; highlightOnly?: true }
export interface PickOptions {
  cancellation: vscode.CancellationToken;
  title: string;
  preview?: string;
  multi?: boolean;
  remove?: boolean;
  allowNote?: boolean;
  currentMemo?: string;
  eligible?: Set<string>;
  summarize?: (choices: TagChoice[]) => string;
}

export function groupSummary(group: GroupEdit, remove = false) {
  const { documents, changes, unchanged, additions } = group;
  const links = changes === 1
    ? remove ? tr("שיוך אחד להסרה", "1 link to remove") : tr("שיוך חדש אחד", "1 new link")
    : changes + (remove ? tr(" שיוכים להסרה", " links to remove") : tr(" שיוכים חדשים", " new links"));
  const existing = unchanged === 1
    ? remove ? tr("שיוך אחד אינו קיים", "1 not linked") : tr("שיוך קיים אחד", "1 existing link")
    : unchanged + (remove ? tr(" שיוכים אינם קיימים", " not linked") : tr(" שיוכים קיימים", " existing links"));
  return [documents === 1 ? tr("מסמך אחד", "1 document") : documents + tr(" מסמכים", " documents"),
    links, unchanged ? existing : "", additions === 1 ? tr("תוספת סוכן אחת", "1 agent addition")
      : additions ? additions + tr(" תוספות סוכן", " agent additions") : ""].filter(Boolean).join(" · ");
}

export function askNote(cancellation: vscode.CancellationToken, value = "") {
  return vscode.window.showInputBox({
    title: tr("הערה פרטית לקטע", "Private note for this passage"),
    prompt: tr("ההערה תישמר בפרויקט. להסרה רוקנו את השדה.", "Stored in this project. Clear the field to remove the note."),
    value, validateInput: v => v.length > 16_000 || v.includes("\0") ? tr("קצרו את ההערה.", "Please shorten the note.") : undefined,
  }, cancellation);
}

function key(choice: TagChoice) { return "id" in choice ? choice.id : "+" + choice.create; }

/** Native picker with explicit prefix mode. Keep checked choices when filtering by a different letter. */
export async function pickTags(data: TagState, options: PickOptions): Promise<PickResult | undefined> {
  if (options.cancellation.isCancellationRequested) return;
  const names = orderedTags(data).filter(t => !options.eligible || options.eligible.has(t.id));
  const selected = new Map<string, TagChoice>();
  const picker = vscode.window.createQuickPick<Item>();
  let multi = !!options.multi, anywhere = false;
  const expand = { iconPath: new vscode.ThemeIcon("search"), tooltip: tr("חפש בכל השם", "Search anywhere in the name") };
  const narrow = { iconPath: new vscode.ThemeIcon("filter"), tooltip: tr("חפש מתחילת השם", "Search from the start") };
  const name = (choice: TagChoice) => "create" in choice ? choice.create : data.tags.get(choice.id)!.name;

  function update() {
    const input = picker.value;
    const chosen = [...selected.values()];
    const fields: Item[] = [];
    picker.title = options.title + (anywhere ? tr(" · חיפוש בכל השם", " · Any part of the name") : "");
    picker.buttons = [anywhere ? narrow : expand];
    picker.placeholder = tr("שם תגית", "Tag name");
    const insert = (choice: TagChoice, create: boolean, description?: string) => {
      const checked = selected.has(key(choice));
      const label = compact(name(choice), 120);
      fields.push({
        label: (multi ? checked ? "$(check) " : "$(circle-outline) " : "") +
          (create ? (multi ? tr("צור ", "Create ") : tr("צור ושייך ", "Create and assign ")) + "“" + label + "”" : label),
        ...(description ? { description: compact(description) } : {}),
        alwaysShow: true, choice,
      });
    };
    if (chosen.length) {
      fields.push({ label: "$(check-all) " + tr("החל בחירה", "Apply selection") + " (" + chosen.length + ")",
        description: compact(chosen.map(name).join(" · "), 160), detail: options.summarize?.(chosen), action: "apply", alwaysShow: true });
    }
    const found = filterTags(names, input, anywhere);
    for (const tag of found) insert({ id: tag.id }, false, tag.definition);
    for (const choice of chosen) if ("create" in choice && filterTags([{ id: "", color: "", definition: "", name: choice.create }], input, anywhere).length) {
      insert(choice, true);
    }
    if (!found.length) {
      fields.push({ label: anywhere ? tr("אין התאמות · חזרה לחיפוש לפי אות", "No matches · Search from start")
        : tr("אין התאמה בתחילת השם · חפש בכל השם", "No prefix match · Search anywhere"),
        alwaysShow: true, action: "scope" });
    }
    let fresh: string | undefined;
    try { fresh = cleanName(input); } catch { /* An empty query only filters existing tags. */ }
    if (!options.remove && fresh && !selected.has("+" + fresh) && !names.some(t => t.name === fresh)) insert({ create: fresh }, true);
    if (!multi) fields.push({ label: "$(list-selection) " + tr("כמה תגיות…", "Choose several tags…"), action: "more", alwaysShow: true });
    if (options.allowNote) fields.push({ label: "$(note) " + (options.currentMemo ? tr("ערוך הערה…", "Edit note…") : tr("הוסף הערה…", "Add note…")),
      alwaysShow: true, action: "note" });
    if (options.allowNote) fields.push({ label: "$(edit) " + tr("הדגש בלבד", "Highlight only"),
      action: "highlight", alwaysShow: true });
    if (options.preview && !chosen.length && fields.length) fields[0]!.detail = compact(options.preview, 160);
    picker.items = fields;
    const active = !input.trim() && chosen.length ? fields[0] : fields.find(i => i.choice);
    picker.activeItems = active ? [active] : [];
  }

  const listeners: vscode.Disposable[] = [];
  const picked = await new Promise<"note" | "highlight" | TagChoice[] | undefined>(resolve => {
    listeners.push(
      options.cancellation.onCancellationRequested(() => { resolve(undefined); picker.hide(); }),
      picker.onDidChangeValue(update),
      picker.onDidTriggerButton(() => { anywhere = !anywhere; update(); }),
      picker.onDidHide(() => resolve(undefined)),
      picker.onDidAccept(() => {
        const item = picker.selectedItems[0] ?? picker.activeItems[0];
        if (!item) return;
        if (item.action === "note" || item.action === "highlight") return resolve(item.action);
        if (item.action === "apply") return resolve([...selected.values()]);
        if (item.action === "scope") anywhere = !anywhere;
        if (item.action === "more") multi = true;
        if (item.choice) {
          if (!multi) return resolve([item.choice]);
          const value = key(item.choice);
          if (!selected.delete(value)) selected.set(value, item.choice);
          picker.value = "";
        }
        update();
      }),
    );
    update();
    picker.show();
  }).finally(() => { for (const listener of listeners) listener.dispose(); picker.dispose(); });
  if (!picked || options.cancellation.isCancellationRequested) return;
  if (picked === "highlight") return { tags: [], highlightOnly: true };
  if (picked !== "note") return { tags: picked };
  const memo = await askNote(options.cancellation, options.currentMemo);
  return memo === undefined ? undefined : { tags: [...selected.values()], memo };
}

export async function tagProperties(tag: Tag, cancellation: vscode.CancellationToken) {
  const action = await vscode.window.showQuickPick([
    { label: tr("שם התגית", "Tag name"), field: "name" as const, description: compact(tag.name) },
    { label: tr("הגדרה", "Definition"), field: "definition" as const, description: compact(tag.definition) },
    { label: tr("צבע ההדגשה", "Highlight color"), field: "color" as const, description: tag.color },
  ], { title: compact(tag.name) }, cancellation);
  if (!action || cancellation.isCancellationRequested) return;
  if (action.field === "color") {
    const colors = ["#e8b439", "#28a395", "#5595e5", "#c97ee0", "#d97887", "#86b547"];
    const labels = [tr("ענבר", "Amber"), tr("טורקיז", "Teal"), tr("כחול", "Blue"), tr("סגול", "Purple"), tr("ורוד", "Pink"), tr("ירוק", "Green")];
    const chosen = await vscode.window.showQuickPick(colors.map((color, i) => ({ label: labels[i]!, color,
      description: color === tag.color ? tr("נוכחי", "Current") : undefined,
      iconPath: new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("editorlm.tagColor" + i)) })),
      { title: action.label }, cancellation);
    return chosen ? { ...tag, color: chosen.color } : undefined;
  }
  const value = await vscode.window.showInputBox({ title: action.label, value: tag[action.field],
    validateInput: input => {
      if (action.field === "definition") return input.length <= 2000 ? undefined : tr("קצרו את ההגדרה.", "Shorten this definition.");
      try {
        cleanName(input);
        return;
      } catch { return tr("בחרו שם באורך 1 עד 120 תווים.", "Choose a name of 1 to 120 characters."); }
    },
  }, cancellation);
  return value === undefined ? undefined : { ...tag, [action.field]: value };
}
