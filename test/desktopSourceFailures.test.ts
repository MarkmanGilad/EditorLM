import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import type { SourceFeedback } from "../src/sources/sourceReadinessFeedback.js";
import { locales } from "../src/ui/interfaceLocale.js";
import { sourceActionText } from "../src/ui/sourceActionMessages.js";

function row(name: string): SourceFeedback {
  return { path: `sources/${name}.pdf`, sourceId: name, versionId: "v1", extraction: "failed", embedding: "pending",
    system: false, color: "red", textAvailable: false, embedded: false, visualReview: false, checksComplete: false,
    automaticPending: false, ocrPages: null, visualItems: null, errors: [{ domain: "extraction", code: "source_rename_eperm" }] };
}

function harness(state = new Map<string, unknown>()) {
  const file = resolve("out/src/ui/desktopSourceFailures.js");
  const local = createRequire(file);
  const warnings: { message: string; actions: string[]; respond: (choice?: string) => void }[] = [];
  const commands: any[][] = [], details: any[][] = [], clipboard: string[] = [];
  const context = { root: "/project", host: "claude-code", pasteAvailable: true, locale: "he" };
  let statusCommand!: () => Promise<void>;
  const window = {
    showWarningMessage: (message: string, ...actions: string[]) => new Promise<string | undefined>(respond => warnings.push({ message, actions, respond })),
    showInformationMessage: async (...args: any[]) => { details.push(args); },
    showQuickPick: async (items: any[]) => items.at(-1),
  };
  const vscode = { window, env: { clipboard: { writeText: async (text: string) => clipboard.push(text) } }, commands: {
    registerCommand: (_id: string, handler: typeof statusCommand) => { statusCommand = handler; },
    executeCommand: async (...args: any[]) => { commands.push(args); if (!context.pasteAvailable) throw Error("unavailable"); return true; },
  } };
  const exports: any = {};
  runInNewContext(readFileSync(file, "utf8"), { exports, require: (id: string) => id === "vscode" ? vscode
    : id.endsWith("/agentNavigation.js") ? { selectedProjectAgents: async () => [context.host], focusSelectedAgent: async () => true } : local(id) });
  const controller = new exports.DesktopSourceFailures({ get: (k: string) => state.get(k),
    update: async (k: string, v: unknown) => state.set(k, v) }, () => context.locale, () => context.root);
  controller.register();
  const item = { command: undefined as string | undefined, text: "", show() {} };
  const update = (rows: SourceFeedback[], unavailable = false) => {
    controller.update(context.root, new Map(rows.map(s => [s.path, s])), unavailable);
    controller.render(item);
  };
  return { update, warnings, item, commands, details, clipboard, context, state, controller, status: () => statusCommand() };
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test("the sources card only offers current local failures and reuses the existing details", async () => {
  const h = harness();
  const failed = row("locked");
  assert.equal(h.controller.available, false);
  h.update([failed]);
  assert.equal(h.controller.available, true);
  h.warnings[0].respond();
  await h.controller.showCurrent();
  assert.equal(h.warnings.length, 1);
  assert.match(h.details[0][0], /locked.pdf/);
  assert.ok(h.details[0].includes("בקש מהסוכן לנסות שוב"));
  assert.equal(h.details.length, 1);
  assert.equal(h.commands.length, 0);
  h.context.root = "/different";
  assert.equal(h.controller.available, false);
  h.context.root = "/project";
  h.update([], true);
  assert.equal(h.controller.available, false);
  h.update([{ ...failed, extraction: "finished", errors: undefined }]);
  assert.equal(h.controller.available, false);
});

test("desktop issues open the preview only on request and never pass source paths to the broker", async () => {
  const h = harness();
  h.update([row("private-person")]);
  assert.ok(h.warnings[0].actions.includes("דיווח על תקלה"));
  assert.equal(h.commands.length, 0);
  h.warnings[0].respond("דיווח על תקלה");
  await settle();
  assert.deepEqual(h.commands, [["editorlm.desktopDiagnostics"]]);
  h.update([row("private-person"),row("unrelated-a"),row("unrelated-b")]);
  h.warnings[1].respond("דיווח על תקלה");
  await settle();
  assert.deepEqual(h.commands[1], ["editorlm.desktopDiagnostics"]);
});

test("missing Azure OCR consent opens My Account and keeps the incident available for retry", async () => {
  const h = harness();
  h.update([{ ...row("scan"), errors: [{ domain: "extraction", code: "azure_ocr_consent_required" }] }]);
  assert.match(h.warnings[0].message, /אישור עיבוד OCR/);
  assert.equal(h.warnings[0].actions[0], "פתיחת החשבון שלי");
  h.warnings[0].respond("פתיחת החשבון שלי");
  await settle();
  assert.deepEqual(h.commands, [["editorlm.myAccount"]]);
  assert.ok(h.item.command);
});

test("a background retry cannot announce the same failure twice, but a new cause or version is reported", () => {
  const h = harness(), source = row("same");
  h.update([source]);
  h.warnings[0].respond();
  h.update([{...source, extraction:"processing", errors:undefined}]);
  h.update([source]);
  assert.equal(h.warnings.length, 1);
  assert.equal(h.controller.available, true);
  const changed = {...source, errors:[{domain:"extraction", code:"source_file_access_failed"}]};
  h.update([changed]);
  assert.equal(h.warnings.length, 2);
  h.warnings[1].respond();
  h.update([{...changed,versionId:"v2"}]);
  assert.equal(h.warnings.length, 3);
  h.warnings[2].respond();
});

test("desktop failure survives dismissal, reload, unreadable status and a retry until recovery", async () => {
  const first = harness(), source = row("scan");
  first.update([source]); first.update([source]);
  assert.equal(first.warnings.length, 1);
  assert.match(first.warnings[0].message, /scan.pdf/);
  assert.match(first.item.text, /מסמך אחד דורש טיפול/);
  first.warnings[0].respond();
  const h = harness(first.state);
  h.update([source]); assert.equal(h.warnings.length, 0);
  assert.equal(h.item.command, "editorlm.showSourceFailures");
  await h.status();
  assert.equal(h.warnings.length, 0);
  assert.match(h.details[0][1].detail, /EPERM/);
  h.update([], true); assert.ok(h.item.command);
  h.update([{ ...source, extraction: "processing", errors: undefined }]); assert.ok(h.item.command);
  h.update([{ ...source, extraction: "finished", errors: undefined }]); assert.equal(h.item.command, undefined);
  h.update([source]); assert.equal(h.warnings.length, 1);
  h.update([{ ...source, versionId: "v2", errors: undefined, extraction: "pending" }]);
  h.warnings[0].respond("בקש מהסוכן לנסות שוב"); await settle();
  assert.equal(h.commands.length, 0); assert.equal(h.item.command, undefined);
});

test("batch warning chooses one failed file and prepares only its failed stage in the selected assistant", async () => {
  for (const host of ["claude-code", "github-copilot", "codex"]) {
    const h = harness(); h.context.host = host;
    const source = { ...row("selected"), extraction: "finished" as const, embedding: "failed" as const,
      errors: [{ domain: "embedding", code: "embedding_unavailable" }] };
    h.update([row("other"), source]); assert.equal(h.warnings.length, 1);
    assert.match(h.warnings[0].message, /2 מסמכים/);
    h.warnings[0].respond("הצג מסמכים"); await settle();
    h.warnings[1].respond("בקש מהסוכן לנסות שוב"); await settle();
    const [command, options] = h.commands[0];
    if (host === "github-copilot") { assert.equal(command, "workbench.action.chat.open"); assert.equal(options.isPartialQuery, true); }
    if (host === "claude-code") assert.equal(command, "claude-vscode.sidebar.open");
    if (host === "codex") assert.equal(command, "_editorlm.pasteCodexDraft");
    const prompt = options?.prompt ?? options?.query ?? h.clipboard[0];
    assert.match(prompt, /sources\/selected.pdf/); assert.match(prompt, /אינדקס/); assert.doesNotMatch(prompt, /other.pdf/);
    h.update([{ ...source, embedding: "finished", errors: undefined }]); assert.ok(h.item.command);
    h.update([{ ...source, embedding: "finished", embedded: true, errors: undefined }]); assert.equal(h.item.command, undefined);
  }
});

test("automatic retries are quiet and Codex has a paste fallback on older desktop bases", async () => {
  const h = harness(), source = row("scan"); h.context.host = "codex"; h.context.pasteAvailable = false;
  h.update([{ ...source, errors: [{ domain: "embedding", code: "embedding_unavailable", automaticRetry: true }] }]);
  assert.equal(h.warnings.length, 0);
  h.update([source]); h.warnings[0].respond("בקש מהסוכן לנסות שוב"); await settle();
  assert.match(h.details[0][0], /להדביק/);
  assert.ok(h.item.command);
});

test("recognition retry drafts preserve the source-specific mode, selected pages and languages", async () => {
  const h = harness();
  const route = { mode: "agent_vision_pages" as const, pages: "3-5", languages: ["heb"] };
  h.update([{ ...row("mixed"), ocrRetry: route }]);
  assert.match(h.warnings[0].message, /זיהוי הטקסט/);
  h.warnings[0].respond("בקש מהסוכן לנסות שוב"); await settle();
  const prompt = h.commands[0][1].prompt;
  assert.match(prompt, /editorlm_start_source_ocr/);
  assert.ok(prompt.includes(JSON.stringify({source: "sources/mixed.pdf", ...route})));
  assert.match(prompt, /עמוד פיזי/);
});

test("localized recovery isolates mixed filenames only for display and keeps the original OCR request", async () => {
  const route = { mode: "agent_vision_pages" as const, pages: "3-5", languages: ["fra", "ara"] };
  for (const locale of locales) {
    const h = harness();
    h.context.locale = locale;
    const source = { ...row("تقرير ٢٠٢٧ — סעיף 3 (USD 1,234.50) {file}"), ocrRetry: route };
    h.update([source]);
    assert.ok(h.warnings[0].message.includes("\u2068" + source.path.slice(8) + "\u2069"));
    assert.equal(h.commands.length, 0);
    h.warnings[0].respond(sourceActionText(locale, "retry"));
    await settle();
    assert.equal(h.commands.length, 1);
    const prompt = h.commands[0][1].prompt;
    assert.match(prompt, /editorlm_get_source_processing_status.*editorlm_start_source_ocr/);
    assert.ok(prompt.includes(JSON.stringify({source: source.path, ...route})));
    assert.doesNotMatch(prompt, /[\u2066-\u2069]/);
  }
});
