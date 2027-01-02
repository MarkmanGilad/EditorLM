import * as vscode from "vscode";
import { cleanName, filterTags, orderedTags, type Tag, type TagChoice, type TagState } from "./model.js";
import type { GroupEdit } from "./actions.js";
import { getInterfaceLocale } from "../ui/interfaceLocale.js";
import { tagCount, tagDisplayPath, tagText } from "./tagMessages.js";

export const compact = (text: string, size = 96) => {
  const value = text.replace(/\s+/gu, " ").trim().replace(/\$\(/g, "$\u200b(");
  return value.length > size ? value.slice(0, size - 1).replace(/[\ud800-\udbff]$/, "") + "…" : value;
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

// QuickPick labels are plain text, including the preview of a newly created
// name. Keep the original value in TagChoice and in all input boxes.
export function tagLabel(value: string, size = 96) {
  return value ? "\u2068" + compact(value, size) + "\u2069" : "";
}

export function tagPathLabel(path: string, size = 96) {
  return tagDisplayPath(compact(path, size));
}

export function groupSummary(group: GroupEdit, remove = false) {
  const { documents, changes, unchanged, additions } = group;
  const links = remove ? tagCount(changes, "removeOne", "removeMany") : tagCount(changes, "linkOne", "linkMany");
  const existing = remove ? tagCount(unchanged, "unlinkedOne", "unlinkedMany") : tagCount(unchanged, "linkedOne", "linkedMany");
  return [tagCount(documents, "documentOne", "documentMany"), links, unchanged ? existing : "",
    additions ? tagCount(additions, "additionOne", "additionMany") : ""].filter(Boolean).join(" · ");
}

export function askNote(cancellation: vscode.CancellationToken, value = "") {
  return vscode.window.showInputBox({
    title: tagText("noteTitle"),
    prompt: tagText("notePrompt"),
    value, validateInput: v => v.length > 16_000 || v.includes("\0") ? tagText("shortenNote") : undefined,
  }, cancellation);
}

function key(choice: TagChoice) { return "id" in choice ? choice.id : "+" + choice.create; }

/** Native picker with explicit prefix mode. Keep checked choices when filtering by a different letter. */
export async function pickTags(data: TagState, options: PickOptions): Promise<PickResult | undefined> {
  if (options.cancellation.isCancellationRequested) return;
  const locale = getInterfaceLocale();
  const names = orderedTags(data, locale).filter(t => !options.eligible || options.eligible.has(t.id));
  const selected = new Map<string, TagChoice>();
  const picker = vscode.window.createQuickPick<Item>();
  let multi = !!options.multi, anywhere = false;
  const expand = { iconPath: new vscode.ThemeIcon("search"), tooltip: tagText("anywhere") };
  const narrow = { iconPath: new vscode.ThemeIcon("filter"), tooltip: tagText("prefix") };
  const name = (choice: TagChoice) => "create" in choice ? choice.create : data.tags.get(choice.id)!.name;

  function update() {
    const input = picker.value;
    const chosen = [...selected.values()];
    const fields: Item[] = [];
    picker.title = options.title + (anywhere ? " · " + tagText("searchMode") : "");
    picker.buttons = [anywhere ? narrow : expand];
    picker.placeholder = tagText("tagName");
    const insert = (choice: TagChoice, create: boolean, description?: string) => {
      const checked = selected.has(key(choice));
      const label = tagLabel(name(choice), 120);
      fields.push({
        label: (multi ? checked ? "$(check) " : "$(circle-outline) " : "") +
          (create ? tagText(multi ? "create" : "assign", { name: label }) : label),
        ...(description ? { description: tagLabel(description) } : {}),
        alwaysShow: true, choice,
      });
    };
    if (chosen.length) {
      fields.push({ label: "$(check-all) " + tagText("apply") + " (" + chosen.length.toLocaleString(getInterfaceLocale(), {useGrouping:false}) + ")",
        description: tagLabel(chosen.map(name).join(" · "), 160), detail: options.summarize?.(chosen), action: "apply", alwaysShow: true });
    }
    const found = filterTags(names, input, anywhere, locale);
    for (const tag of found) insert({ id: tag.id }, false, tag.definition);
    for (const choice of chosen) if ("create" in choice &&
        filterTags([{ id: "", color: "", definition: "", name: choice.create }], input, anywhere, locale).length) {
      insert(choice, true);
    }
    if (!found.length) {
      fields.push({ label: anywhere ? tagText("noMatches")
        : tagText("noStart"),
        alwaysShow: true, action: "scope" });
    }
    let fresh: string | undefined;
    try { fresh = cleanName(input); } catch { /* An empty query only filters existing tags. */ }
    if (!options.remove && fresh && !selected.has("+" + fresh) && !names.some(t => t.name === fresh)) insert({ create: fresh }, true);
    if (!multi) fields.push({ label: "$(list-selection) " + tagText("multiple"), action: "more", alwaysShow: true });
    if (options.allowNote) fields.push({ label: "$(note) " + (options.currentMemo ? tagText("editNote") : tagText("addNote")),
      alwaysShow: true, action: "note" });
    if (options.allowNote) fields.push({ label: "$(edit) " + tagText("highlight"),
      action: "highlight", alwaysShow: true });
    if (options.preview && !chosen.length && fields.length) fields[0]!.detail = tagLabel(options.preview, 160);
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
    { label: tagText("tagName"), field: "name" as const, description: tagLabel(tag.name) },
    { label: tagText("definition"), field: "definition" as const, description: tagLabel(tag.definition) },
    { label: tagText("color"), field: "color" as const, description: tag.color },
  ], { title: tagLabel(tag.name) }, cancellation);
  if (!action || cancellation.isCancellationRequested) return;
  if (action.field === "color") {
    const colors = ["#e8b439", "#28a395", "#5595e5", "#c97ee0", "#d97887", "#86b547"];
    const labels = [tagText("amber"), tagText("teal"), tagText("blue"), tagText("purple"), tagText("pink"), tagText("green")];
    const chosen = await vscode.window.showQuickPick(colors.map((color, i) => ({ label: labels[i]!, color,
      description: color === tag.color ? tagText("current") : undefined,
      iconPath: new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("editorlm.tagColor" + i)) })),
      { title: action.label }, cancellation);
    return chosen ? { ...tag, color: chosen.color } : undefined;
  }
  const value = await vscode.window.showInputBox({ title: action.label, value: tag[action.field],
    validateInput: input => {
      if (action.field === "definition") return input.length <= 2000 ? undefined : tagText("shortenDefinition");
      try {
        cleanName(input);
        return;
      } catch { return tagText("nameLength"); }
    },
  }, cancellation);
  return value === undefined ? undefined : { ...tag, [action.field]: value };
}
