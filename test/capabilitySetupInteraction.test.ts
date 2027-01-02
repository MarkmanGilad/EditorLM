import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { loadCapabilitySetupModel, readCapabilitySetupDefaults } from "../src/capabilities/setupDefaults.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { readSetupProgress } from "../src/capabilities/setupProgress.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { setupText } from "../src/ui/setupMessages.js";
import { capabilityMessage, capabilityEffectMessage, hostConsentText, setupConfirmationText, assistantProgressText } from "../src/ui/capabilityMessages.js";
import { buildProjectSettingsMarkdown } from "../src/core/projectSettings.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";
import { refreshManagedProjectShell } from "../src/project/projectInitializer.js";
import { CapabilityManager } from "../src/capabilities/manager.js";
import { direction, languageChoices, locales, nativeNames, projectLanguage } from "../src/core/languages.js";

// Execute the real webview script against a minimal DOM. No VS Code, downloads
// or browser installation; these assertions cover behavior, not visual layout.
function render(defaults: Parameters<typeof capabilitySetupHtml>[3], saved?: unknown, locale = "en", error = "", catalog: CapabilityRelease[] = [], platform: string = process.platform) {
  class Element {
    hidden = false; disabled = false; checked = false; value = ""; type = ""; textContent = ""; dir = "";
    onclick?: () => void;
    oninput?: () => void;
    onchange?: (event: {stopPropagation(): void}) => void;
    children: unknown[] = [];
    constructor(public id = "") {}
    focused = false;
    focus() { this.focused = true; }
    replaceChildren() { this.children = []; }
    append(...items: unknown[]) { this.children.push(...items); }
  }
  const elements = new Map<string, Element>();
  for (const id of ["agent-visibility", "manage-codex", "manage-claude-code", "manage-github-copilot"]) elements.set(id, new Element(id));
  elements.set("close-page", new Element("close-page"));
  for (const id of ["download-summary", "initial-error"]) elements.set(id, new Element(id));
  if (defaults?.preinstalledAgents && defaults.preProject) {
    for (const id of ["folder-mode", "project-name", "name-field", "selected-location", "choose-location", "destination"]) elements.set(id, new Element(id));
  }
  for (const id of ["partial-setup", "complete-setup"]) elements.set(id, new Element(id));
  for (const id of ["project-folder-step", "project-folder-title", "folder-error", "open-project", "folder-back"]) elements.set(id, new Element(id));
  elements.get("project-folder-step")!.hidden = true;
  for (const id of ["interface", "conversation", "artifact", "install", "confirm", "cancel", "retry", "verify", "resume", "choices", "confirmation", "summary", "status", "failure-banner", "host-status", "done", "selection-hint", "setup-note", "progress", "connection-help", "technical-details", "technical-section", "diagnostics", "diagnostic-section", "background-note"]) elements.set(id, new Element(id));
  const inputs = (defaults?.preinstalledAgents ? catalog.filter(release => release.category !== "provider").map(release => release.id) : ["provider.codex", "provider.claude-code", "provider.github-copilot"]).map(value => { const el = new Element(); el.value = value; el.type = "checkbox"; return el; });
  const repair = Object.assign(new Element(), { dataset: { action: "repair" } });
  const listeners: Record<string, (event: any) => void> = {};
  const messages: any[] = [];
  const form = {
    querySelectorAll: (selector: string) => selector === "input[name=provider]" ? inputs : selector === "input,select" ? [...inputs, ...["interface", "conversation", "artifact"].map(id => elements.get(id)!)] : inputs.filter(input => input.checked),
    querySelector: () => inputs.find(input => input.checked),
    addEventListener: (name: string, callback: (event: any) => void) => { listeners[name] = callback; },
  };
  let receive!: (event: any) => void;
  let stored = saved;
  const html = capabilitySetupHtml(catalog, error, locale, defaults, platform);
  if (html.includes('id="transcription-order"')) {
    for (const id of ["transcription-first", "save-transcription-order", "transcription-note", "expired-settings", "reopen-settings"]) elements.set(id, new Element(id));
  }
  if (html.includes('id="startup-mode"')) {
    elements.set("startup-mode", new Element("startup-mode"));
    elements.set("startup-note", new Element("startup-note"));
    elements.get("install")!.textContent = "Apply settings";
  }
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
  runInNewContext(script, {
    acquireVsCodeApi: () => ({ getState: () => stored, setState: (state: unknown) => { stored = state; }, postMessage: (message: unknown) => messages.push(message) }),
    document: { querySelector: () => form, getElementById: (id: string) => elements.get(id), querySelectorAll: (selector: string) => selector === "[data-action]" && defaults?.maintenance ? [repair] : [], createElement: () => new Element() },
    window: { addEventListener: (_name: string, callback: typeof receive) => { receive = callback; } },
  });
  return { html, inputs, elements, messages, repair, saved: () => stored, change: (id: string) => listeners.change({ target: elements.get(id) }),
    focus: (id: string) => listeners.focusin({ target: elements.get(id) }),
    submit: () => listeners.submit({ preventDefault() {} }), receive: (data: unknown) => receive({ data }) };
}

test("only live messages carry the setup document identity, never restored selection state", () => {
  const panel = render({ revision:"1", documentId:"current", maintenance:true, ids:[] });
  panel.elements.get("interface")!.value = "fr";
  panel.change("interface");
  panel.submit();
  assert.deepEqual(panel.messages.map(m => m.action),["ready","locale","install"]);
  assert.ok(panel.messages.every(m => m.documentId === "current"));
  assert.equal(Object.hasOwn(panel.saved() as object,"documentId"),false);
  const after = render({ revision:"1", documentId:"new", localeRefresh:true }, panel.saved(),"fr");
  assert.equal(after.messages[0].documentId,"new");
  assert.equal(after.messages[0].action,"localeReady");
});

test("no selected agents can continue and completion shows no connection warnings", () => {
  const page = render({});
  assert.deepEqual(page.inputs.map(input => input.checked), [false, false, false]);
  assert.equal(page.elements.get("install")!.disabled, false);
  page.submit();
  assert.equal(page.messages.at(-1).action, "install");
  assert.equal(page.messages.at(-1).hosts.length, 0);
  page.receive({ state: "completed", hosts: [] });
  assert.equal(page.elements.get("host-status")!.hidden, true);
  assert.equal(page.elements.get("connection-help")!.hidden, true);
  assert.equal(page.elements.get("failure-banner")!.hidden, true);
});

test("every direction keeps the requested ISO display order and named project options in the rendered HTML", () => {
  const codes = ["en", "fr", "es", "ar", "he"];
  for (const locale of codes) {
    const page = render({}, undefined, locale);
    for (const id of ["interface", "conversation", "artifact"]) {
      const select = page.html.match(new RegExp('<select id="' + id + '"[^>]*>(.*?)</select>'))?.[1];
      assert.ok(select);
      const options = [...select.matchAll(/<option value="([^"]+)" lang="([^"]+)" dir="([^"]+)"( selected)?>([^<]+)<\/option>/g)];
      assert.deepEqual(options.map(option => option[1]), id === "interface" ? codes : codes.map(projectLanguage));
      assert.deepEqual(options.map(option => option[2]), codes);
      assert.deepEqual(options.map(option => option[3]), codes.map(direction));
      assert.deepEqual(options.filter(option => option[4]).map(option => option[2]), [locale]);
      assert.deepEqual(options.map(option => option[5]), codes.map(code => nativeNames[code as keyof typeof nativeNames]));
    }
  }
});

test("all 125 display, conversation and document combinations survive a direction change and folder handoff", () => {
  let tested = 0;
  for (const locale of locales) for (const conversation of languageChoices) for (const artifact of languageChoices) {
    const defaults = { preProject: true, revision: "session", conversation, artifact, ids: ["provider.codex"] };
    const page = render(defaults, undefined, locale);
    assert.ok(page.html.includes(`<html lang="${locale}" dir="${direction(locale)}">`));
    for (const code of locales) {
      const entry = `<option value="${projectLanguage(code)}" lang="${code}" dir="${direction(code)}"`;
      assert.equal(page.html.split(entry).length - 1, 2);
      assert.ok(page.html.includes(`>${nativeNames[code]}</option>`));
    }
    const next = direction(locale) === "rtl" ? "es" : "ar";
    page.elements.get("interface")!.value = next;
    page.change("interface");
    const submitted = page.messages.at(-1);
    assert.equal(submitted.action, "saveDraft");
    assert.equal(submitted.displayChanged, true);
    assert.equal(submitted.locale, next);
    assert.equal(submitted.interface, projectLanguage(next));
    assert.equal(submitted.approved, false);
    assert.equal(submitted.conversation, conversation);
    assert.equal(submitted.artifact, artifact);
    assert.equal("approved" in (page.saved() as object), false);
    const resumed = render({ ...defaults, localeRefresh: true, focusLanguage: true }, page.saved(), next);
    assert.ok(resumed.elements.get("interface")!.focused);
    assert.equal(resumed.elements.get("conversation")!.value, conversation);
    assert.equal(resumed.elements.get("artifact")!.value, artifact);
    assert.equal(resumed.elements.get("interface")!.dir, direction(next));
    assert.equal(resumed.elements.get("conversation")!.dir, ["Arabic", "Hebrew"].includes(conversation) ? "rtl" : "ltr");
    assert.equal(resumed.elements.get("artifact")!.dir, ["Arabic", "Hebrew"].includes(artifact) ? "rtl" : "ltr");
    assert.equal(resumed.messages.at(-1).action, "localeReady");
    resumed.submit();
    resumed.elements.get("open-project")!.onclick!();
    assert.equal(resumed.messages.at(-1).action, "chooseProject");
    assert.deepEqual(Array.from(resumed.messages.at(-1).hosts), ["provider.codex"]);
    assert.equal(resumed.messages.at(-1).conversation, conversation);
    assert.equal(resumed.messages.at(-1).artifact, artifact);
    assert.equal(resumed.messages.at(-1).approved, false);
    tested++;
  }
  assert.equal(tested, 125);
});

test("external display changes preserve the active field, project name and agent selection without reusing an approval", () => {
  const defaults = { preinstalledAgents: true, preProject: true, revision: "account", projectLocation: "/Documents" };
  const initial = render(defaults, undefined, "ar");
  initial.elements.get("project-name")!.value = "مشروع 42 — Paris";
  initial.elements.get("project-name")!.oninput!();
  initial.focus("project-name");
  initial.elements.get("artifact")!.value = "Hebrew";
  initial.change("artifact");
  assert.equal(initial.messages.at(-1).approved, false);
  const restored = render({ ...defaults, localeRefresh: true }, initial.saved(), "fr");
  assert.equal(restored.elements.get("project-name")!.value, "مشروع 42 — Paris");
  assert.equal(restored.elements.get("project-name")!.focused, true);
  assert.equal(restored.elements.get("artifact")!.value, "Hebrew");
  assert.equal(restored.elements.get("artifact")!.dir, "rtl");
  assert.equal("approved" in (restored.saved() as object), false);
  assert.deepEqual(restored.messages.map(message => message.action), ["localeReady"]);
});

test("settings in every language show cloud OCR guidance, independent language choices and safe mixed text", () => {
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "fixture";
    const common = {
      schemaVersion: 1 as const, keyId: "test", minimumClientVersion: "1.0.0", defaultLocale: "en",
      assets: [], targets: [], dependencies: [], components: [],
    };
    const catalog: CapabilityRelease[] = [
      { ...common, id: "provider.codex", category: "provider", version: "2.8.2", locales: { en: { title: "Codex", description: "Codex" } } },
      { ...common, id: "ocr.fra", category: "ocr-language", version: "1.4.0", locales: { en: { title: "French package", description: "Unneeded" } } },
    ];
    for (const locale of locales) {
      const page = render({ maintenance: true, ids: ["provider.codex"], ocrLanguages: ["ara"] }, undefined, locale, "<b>test</b>", catalog);
      const visible = page.html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, "").replace(/<option\b[^>]*>[^<]*<\/option>/g, "");
      if (locale !== "he") assert.doesNotMatch(visible, /[\u0590-\u05ff]/u);
      assert.doesNotMatch(visible, /ocr\.fra|French package|<b>test<\/b>|id="ocr-options"/);
      assert.match(visible, /&lt;b&gt;test&lt;\/b&gt;/);
      assert.ok(visible.includes(new Intl.DisplayNames(locale, { type: "language" }).of("ar")!));
      assert.equal(page.elements.get("conversation")!.value, projectLanguage(locale));
      assert.equal(page.elements.get("artifact")!.value, projectLanguage(locale));
      assert.equal(page.elements.get("install")!.disabled, true);
      assert.match(page.html, /default-src 'none'; style-src 'nonce-[^']+'; script-src 'nonce-[^']+'/);
    }
  } finally {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
  }
});

test("unified project setup keeps the name across language renders and separates existing/new locations", () => {
  const defaults = {preinstalledAgents: true, preProject: true, revision: "account-1", documentsRoot: "/personal/Documents", projectLocation: "/personal/Documents"};
  const page = render(defaults);
  page.elements.get("project-name")!.value = "Algebra";
  page.elements.get("project-name")!.oninput!();
  page.receive({location: "/personal/Documents/Math/Year 3", folderMode: "new"});
  page.elements.get("folder-mode")!.value = "existing";
  page.change("folder-mode");
  assert.equal(page.elements.get("selected-location")!.textContent, "Choose an existing folder");
  page.receive({location: "/personal/Documents/Existing", folderMode: "existing"});
  page.elements.get("folder-mode")!.value = "new";
  page.change("folder-mode");
  assert.equal(page.elements.get("selected-location")!.textContent, "Documents / Math / Year 3");
  page.elements.get("interface")!.value = "he";
  page.change("interface");
  const restored = render({...defaults, projectLocation: "/personal/Documents/Math/Year 3", existingLocation: "/personal/Documents/Existing"}, page.saved(), "he");
  assert.equal(restored.elements.get("project-name")!.value, "Algebra");
  assert.equal(restored.elements.get("folder-mode")!.value, "new");
  restored.submit();
  assert.equal(restored.messages.at(-1).action, "chooseProject");
  assert.equal(restored.messages.at(-1).approved, true);
  assert.equal(restored.messages.at(-1).projectName, "Algebra");
  assert.equal(restored.elements.get("project-folder-step")!.hidden, true);
});

test("folder handoff shows review without submitting or accepting; Back preserves all choices", () => {
  for (const locale of ["en", "he"]) {
    const page = render({ reviewToken: "render-1", ids: ["provider.codex", "provider.claude-code"], conversation: "Hebrew", artifact: "French" }, undefined, locale);
    assert.equal(page.elements.get("choices")!.hidden, true);
    assert.deepEqual(JSON.parse(JSON.stringify(page.messages)), [{ action: "ready", reviewToken: "render-1" }]);
    page.submit();
    assert.equal(page.messages.length, 1);
    page.receive({ confirmationId: "resolved-plan", summary: "Review selected packages" });
    assert.equal(page.elements.get("confirm")!.hidden, false);
    assert.equal(page.messages.length, 1);
    page.elements.get("cancel")!.onclick!();
    assert.equal(page.messages.at(-1).accepted, false);
    page.receive({ state: "cancelled" });
    assert.equal(page.elements.get("choices")!.hidden, false);
    assert.deepEqual(page.inputs.map(input => input.checked), [true, true, false]);
    assert.equal(page.elements.get("conversation")!.value, "Hebrew");
    assert.equal(page.elements.get("artifact")!.value, "French");
    page.submit();
    assert.equal(page.messages.at(-1).action, "install");
    assert.ok(!page.messages.some(message => message.accepted === true));
  }
});

test("failed automatic review returns to editable choices without losing the selection", () => {
  const page = render({ reviewToken: "render-1", ids: ["provider.codex"] });
  page.receive({ reviewFailed: "Catalog unavailable" });
  assert.equal(page.elements.get("choices")!.hidden, false);
  assert.equal(page.elements.get("install")!.disabled, false);
  assert.equal(page.inputs[0].checked, true);
});

test("settings Close dismisses the page without submitting choices or completing setup", () => {
  for (const locale of ["he", "en"]) {
    const page = render({ maintenance: true, revision: "settings", ids: ["provider.codex"] }, undefined, locale);
    assert.ok(page.html.includes(`<button type="button" id="close-page" class="secondary">${locale === "he" ? "סגור" : "Close"}</button>`));
    for (const state of [undefined, "awaiting_confirmation", "downloading", "applying", "failed", "completed"]) {
      if (state) page.receive({ state });
      const before = page.messages.length;
      page.elements.get("close-page")!.onclick!();
      assert.equal(page.messages.length, before + 1);
      assert.deepEqual(Object.keys(page.messages.at(-1)), ["action"]);
      assert.equal(page.messages.at(-1).action, "dismiss");
    }
  }
});

test("unselected-agent links open only native extension details and never submit choices", () => {
  for (const locale of ["en", "he"]) {
    for (const selected of ["codex", "claude-code"]) {
      const other = selected === "codex" ? "claude-code" : "codex";
      const page = render({ maintenance: true, revision: "settings", ids: [`provider.${selected}`] }, undefined, locale);
      assert.equal(page.elements.get("agent-visibility")!.hidden, false);
      assert.equal(page.elements.get(`manage-${selected}`)!.hidden, true);
      assert.equal(page.elements.get(`manage-${other}`)!.hidden, false);
      assert.match(page.html, /Disable \(Workspace\)/);
      assert.match(page.html, /Enable \(Workspace\)/);
      assert.match(page.html, locale === "he" ? /פרויקטים אחרים נשארים במצבם/ : /Other projects keep their own state/);
      const before = page.messages.length;
      const savedBefore = JSON.stringify(page.saved());
      page.elements.get(`manage-${other}`)!.onclick!();
      assert.equal(page.messages.length, before + 1);
      assert.deepEqual(JSON.parse(JSON.stringify(page.messages.at(-1))), { action: "openAgentExtension", host: other });
      assert.equal(JSON.stringify(page.saved()), savedBefore);
      page.elements.get(`manage-${selected}`)!.onclick!();
      assert.equal(page.messages.length, before + 1, "Hidden selected-agent links must not act");
    }
  }
});

test("agent guidance follows choices but stays hidden before a folder and during setup", () => {
  const page = render({ maintenance: true, revision: "r", ids: ["provider.codex", "provider.claude-code", "provider.github-copilot"] });
  assert.equal(page.elements.get("agent-visibility")!.hidden, true);
  page.inputs[1].checked = false;
  page.change("conversation");
  assert.equal(page.elements.get("agent-visibility")!.hidden, false);
  assert.deepEqual(page.messages.map(message => message.action), ["ready"]);
  page.submit();
  page.receive({ confirmationId: "confirm", summary: "Review" });
  for (const state of [undefined, "downloading", "verifying", "applying", "checking_setup", "awaiting_host_reload", "failed"]) {
    if (state) page.receive({ state });
    assert.equal(page.elements.get("agent-visibility")!.hidden, true);
    const before = page.messages.length;
    page.elements.get("manage-claude-code")!.onclick!();
    assert.equal(page.messages.length, before);
  }
  for (const state of ["cancelled", "completed"]) {
    page.receive({ state });
    assert.equal(page.elements.get("agent-visibility")!.hidden, false);
  }
  const fresh = render({ preProject: true, ids: ["provider.codex"] });
  assert.equal(fresh.elements.get("agent-visibility")!.hidden, true);
  fresh.elements.get("manage-claude-code")!.onclick!();
  assert.deepEqual(fresh.messages.map(message => message.action), ["ready"]);
});

test("reinstall label is localized while keeping the existing repair action", () => {
  for (const locale of ["he", "en"]) {
    const html = capabilitySetupHtml([], "", locale, { maintenance: true });
    assert.ok(html.includes(`data-action="repair">${locale === "he" ? "התקנה מחדש" : "Reinstall"}</button>`));
    assert.doesNotMatch(html, /Repair selected|תקן נבחרים/);
  }
});

test("settings has one Apply changes action and Reinstall ignores unsaved selections", () => {
  for (const locale of ["he", "en"]) {
    const ids = ["editorlm.core", "provider.codex"];
    const catalog = ["provider.codex", "provider.claude-code"].map(id => ({ schemaVersion: 1, keyId: "fixture", minimumClientVersion: "1.4.0", targets: [], dependencies: [], components: [], assets: [], id, category: "provider", version: "1.4.0", defaultLocale: "en", locales: { en: { title: id, description: "Assistant" } } } as CapabilityRelease));
    const page = render({ ids, maintenance: true, revision: "settings-current" }, undefined, locale, "", catalog);
    assert.match(page.html, locale === "he" ? /החל שינויים/ : /Apply changes/);
    assert.doesNotMatch(page.html, /data-action="(?:update|disable)"|Advanced options|אפשרויות מתקדמות/);
    page.inputs[0].checked = false;
    page.inputs[1].checked = true;
    page.change("conversation");
    assert.deepEqual(page.messages.map(message => message.action), ["ready"]);
    page.repair.onclick!();
    assert.equal(page.messages.at(-1).action, "repair");
    assert.deepEqual(Array.from(page.messages.at(-1).ids), ids);
    page.submit();
    assert.equal(page.messages.at(-1).action, "install");
    assert.deepEqual(Array.from(page.messages.at(-1).ids), ["provider.claude-code"]);
    assert.equal(page.messages.at(-1).revision, "settings-current");
    assert.ok(!page.messages.some(message => message.action === "confirm"));
  }
});

test("pre-project onboarding explains the folder inline before any explicit folder action", () => {
  const page = render({ revision: "pre-project:account", preProject: true, ids: ["provider.codex"] });
  assert.match(page.html, /Next: choose a project folder/);
  assert.match(page.html, /Nothing is downloaded until you confirm/);
  assert.equal(page.inputs[0].checked, true);
  page.submit();
  assert.equal(page.elements.get("project-folder-step")!.hidden, false);
  assert.equal(page.elements.get("choices")!.hidden, true);
  assert.equal(page.messages.some(message => message.action === "chooseProject"), false);
  page.elements.get("folder-back")!.onclick!();
  assert.equal(page.elements.get("choices")!.hidden, false);
  page.submit();
  page.elements.get("open-project")!.onclick!();
  assert.equal(page.messages.at(-1).action, "chooseProject");
  assert.equal(page.messages.at(-1).projectFolder, undefined);
  assert.deepEqual(Array.from(page.messages.at(-1).hosts), ["provider.codex"]);
  assert.equal(page.elements.get("install")!.disabled, true);
  const count = page.messages.length;
  page.elements.get("open-project")!.onclick!();
  assert.equal(page.messages.length, count);
  page.receive({ folderError: "Choose an empty folder" });
  assert.equal(page.elements.get("folder-error")!.textContent, "Choose an empty folder");
  assert.equal(page.elements.get("open-project")!.disabled, false);
  page.elements.get("open-project")!.onclick!();
  assert.equal(page.messages.at(-1).action, "chooseProject");
  page.receive({ resumeChoices: true });
  assert.equal(page.elements.get("install")!.disabled, false);
  assert.equal(page.elements.get("project-folder-step")!.hidden, true);
});

test("folder selection is localized and logout is absent from the setup page", () => {
  for (const locale of ["en", "he"]) {
    const page = render({ revision: "pre-project", preProject: true, ids: ["provider.codex"] }, undefined, locale);
    page.submit();
    page.elements.get("open-project")!.onclick!();
    assert.equal(page.messages.at(-1).action, "chooseProject");
    assert.doesNotMatch(page.html, /id="project-folder"|sign-out|signOut/);
    assert.match(page.html, locale === "he" ? /בחר תיקיית פרויקט/ : /Choose project folder/);
  }
});

test("setup shows one stage at a time, keeps consent visible and hides technical detail", () => {
  const page = render({ revision: "r", ids: ["provider.codex"] });
  page.submit();
  page.receive({ confirmationId: "approval", summary: "Codex\nI agree to connect EditorLM tools", details: "provider.codex · 1.4.0" });
  assert.equal(page.elements.get("choices")!.hidden, true);
  assert.equal(page.elements.get("install")!.hidden, true);
  assert.match(page.elements.get("summary")!.textContent, /I agree/);
  assert.match(page.elements.get("technical-details")!.textContent, /1.4.0/);
  assert.match(page.html, /<details id="technical-section" hidden>/);
  page.elements.get("cancel")!.onclick!();
  assert.equal(page.messages.at(-1).accepted, false);
  page.receive({ state: "cancelled" });
  assert.equal(page.elements.get("choices")!.hidden, false);
  assert.equal(page.elements.get("install")!.hidden, false);
  assert.equal(page.inputs[0].checked, true);
  for (const state of ["downloading", "verifying", "applying", "awaiting_host_reload", "completed"]) {
    page.receive({ state });
    assert.equal(page.elements.get("choices")!.hidden, true);
    assert.equal(page.elements.get("confirmation")!.hidden, true);
    assert.equal(page.elements.get("verify")!.hidden, state !== "awaiting_host_reload");
    assert.equal(page.elements.get("done")!.hidden, state !== "completed");
  }
  page.elements.get("done")!.onclick!();
  assert.equal(page.messages.at(-1).action, "close");
  page.receive({ state: "failed", error: "Please try again", details: "Local backup retained" });
  assert.equal(page.elements.get("choices")!.hidden, true, "Retry applies the saved transaction, not edited checkboxes");
  assert.equal(page.elements.get("failure-banner")!.hidden, false);
  assert.equal(page.elements.get("status")!.textContent, "Please try again");
  assert.equal(page.elements.get("diagnostics")!.textContent, "Local backup retained");
  page.receive({ state: "completed" });
  assert.equal(page.elements.get("failure-banner")!.hidden, true);
  page.receive({ state: "unexpected-internal-state" });
  assert.equal(page.elements.get("status")!.textContent, "Working…");
});

test("setup failure is announced in a prominent red alert in both languages", () => {
  for (const [locale, text] of [["en", "Installation failed and did not finish"], ["he", "ההתקנה נכשלה ולא הושלמה"]] as const) {
    const page = render({ revision: `failure-${locale}`, ids: ["provider.codex"] }, undefined, locale);
    assert.match(page.html, new RegExp(`<p id="failure-banner" class="failure-banner" role="alert" aria-live="assertive" hidden>[^<]*${text}`));
    assert.match(page.html, /\.failure-banner\{color:var\(--vscode-errorForeground,#f14c4c\);border:2px solid currentColor/);
    page.receive({ state: "failed", error: "Setup failed" });
    assert.equal(page.elements.get("failure-banner")!.hidden, false);
  }
});

test("real transaction cancellation reaches the webview before any project or host state exists", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-cancel-progress-"));
  const page = render({ revision: "r", ids: ["provider.codex"] });
  let decide!: (value: boolean) => void;
  let show!: () => void;
  const shown = new Promise<void>(resolve => { show = resolve; });
  let effects = 0, hostReads = 0;
  const manager = new CapabilityManager({ root, scope: "fixture", handlers: new Map(),
    gateway: { resolve: async () => ({ releases: [], totalBytes: 0 }), authorize: async () => {}, asset: async () => { effects++; return new Response(); } },
    confirm: async () => new Promise<boolean>(resolve => { decide = resolve; page.receive({ confirmationId: "first", summary: "Review" }); show(); }),
  });
  const service = { dispatch: async (request: Record<string, unknown>) => manager.status(String(request.operation_id)),
    hostStatus: async () => { hostReads++; throw Error("capability_project_not_configured"); } };
  try {
    page.submit();
    const operation = await manager.install([{ id: "provider.codex" }], "cancel-fixture");
    await shown;
    page.receive(await readSetupProgress(service, operation.operationId));
    assert.equal(page.elements.get("confirmation")!.hidden, false);
    page.elements.get("cancel")!.onclick!();
    decide(page.messages.at(-1).accepted);
    await manager.settled(operation.operationId);
    page.receive(await readSetupProgress(service, operation.operationId));
    assert.equal(hostReads, 0);
    assert.equal(effects, 0);
    assert.equal(page.elements.get("choices")!.hidden, false);
    assert.equal(page.elements.get("install")!.disabled, false);
    page.submit();
    page.receive({ confirmationId: "second", summary: "Review again" });
    assert.equal(page.elements.get("confirm")!.disabled, false);
    assert.equal(page.elements.get("cancel")!.disabled, false);
    page.elements.get("confirm")!.onclick!();
    assert.equal(page.messages.at(-1).confirmationId, "second");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("progress and terminal failures leave confirmation even when host diagnostics are unavailable", async () => {
  const page = render({ revision: "r", ids: ["provider.codex"] });
  page.submit();
  page.receive({ confirmationId: "install", summary: "Approve" });
  page.elements.get("confirm")!.onclick!();
  let state = "awaiting_confirmation", hostReads = 0;
  const service = { dispatch: async () => ({ state, ...(state === "failed" ? { error: "registration_inventory_invalid" } : {}) }),
    hostStatus: async () => { hostReads++; throw Error("capability_state_repair_required"); } };
  for (state of ["downloading", "verifying", "applying", "awaiting_host_reload", "failed"]) {
    const progress = await readSetupProgress(service, "operation");
    page.receive({ ...progress, error: progress.error ? capabilityMessage(progress.error, "en") : undefined });
    assert.equal(page.elements.get("confirmation")!.hidden, true);
    assert.equal(page.elements.get("progress")!.hidden, false);
    assert.equal(page.elements.get("verify")!.hidden, state !== "awaiting_host_reload");
  }
  assert.equal(hostReads, 2);
  assert.equal(page.elements.get("resume")!.hidden, false);
  assert.match(page.elements.get("status")!.textContent, /ownership data is invalid/);
});

test("an interrupted operation offers explicit resume after VS Code reload", () => {
  const page = render({ revision: "r", ids: ["provider.codex"] });
  for (const state of ["awaiting_confirmation", "downloading", "verifying", "applying"]) {
    page.receive({ state, canResume: true });
    assert.equal(page.elements.get("resume")!.hidden, false);
    assert.equal(page.elements.get("resume")!.disabled, false);
    assert.match(page.elements.get("status")!.textContent, /Setup was interrupted/);
  }
});

test("confirmation separates package identities from consent and reports assistant download uncertainty", () => {
  const release: CapabilityRelease = { schemaVersion: 1, keyId: "fixture", id: "provider.codex", version: "1.4.0", category: "provider", minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "Codex", description: "Assistant" } }, targets: [], dependencies: [], components: [], assets: [] };
  for (const locale of ["en", "he"]) {
    const result = setupConfirmationText({ releases: [release], totalBytes: 2_639_926 }, "C:/My project", ["codex"], locale);
    assert.match(result.summary, /Codex/);
    assert.match(result.summary, /ChatGPT/);
    assert.match(result.summary, /C:\/My project/);
    assert.match(result.summary, /2.6 MB/);
    assert.doesNotMatch(result.summary, /provider.codex|1\.4\.0|Claude/);
    assert.match(result.details, /provider.codex · 1.4.0/);
  }
  assert.match(setupConfirmationText({ releases: [release], totalBytes: 0 }, "project", [], "en").summary, /additional data/);
});

test("French, Spanish and Arabic reviews mark the full English approval as a separate LTR block", () => {
  const hosts = ["codex", "claude-code"] as const;
  const approved = hostConsentText([...hosts], "en");
  for (const locale of locales) {
    const page = render({ revision: "review" }, undefined, locale);
    const plan = { releases: [], totalBytes: 0 };
    const review = setupConfirmationText(plan, "C:/דוגמה/مشروع 42/<script>", [...hosts], locale);
    page.receive({ confirmationId: "review", ...review });
    const summary = page.elements.get("summary")!;
    assert.equal(page.elements.get("confirmation")!.hidden, false);
    assert.equal(page.messages.some(message => message.action === "confirmSetup"), false);
    if (locale === "en" || locale === "he") {
      assert.equal(review.englishApprovalFrom, undefined);
      assert.ok(summary.textContent.endsWith(hostConsentText([...hosts], locale)));
      assert.equal(summary.children.length, 0);
    } else {
      assert.ok(review.summary.endsWith(approved), "the plain-text fallback must contain the complete approval");
      assert.ok(summary.textContent.trimEnd().endsWith(setupText(locale, "approvalInEnglish")));
      assert.equal(summary.children.length, 1);
      const block = summary.children[0] as { lang: string; dir: string; textContent: string };
      assert.equal(block.lang, "en");
      assert.equal(block.dir, "ltr");
      assert.equal(block.textContent, approved);
      assert.doesNotMatch(block.textContent, /GitHub|Copilot|<script>/);
      assert.equal(summary.textContent + block.textContent, review.summary);
    }
    page.receive({ confirmationId: "review-2", ...setupConfirmationText(plan, "project", [], locale) });
    assert.equal(summary.children.length, 0);
    assert.doesNotMatch(summary.textContent, /ChatGPT|Claude/);
    assert.ok(!summary.textContent.includes(setupText(locale, "approvalInEnglish")));
  }
});

test("wizard preserves same-revision drafts but canonical state wins after install or account change", () => {
  const first = render({ revision: "account-project-state-1", ids: ["provider.codex"] });
  first.inputs[1].checked = true;
  first.elements.get("interface")!.value = "he";
  first.change("interface");
  const localized = render({ revision: "account-project-state-1", ids: ["provider.codex"] }, first.saved(), "he");
  assert.equal(localized.inputs[1].checked, true);
  const retryCatalog = render({ revision: "account-project-state-1" }, localized.saved(), "he", "Unavailable");
  assert.equal(retryCatalog.inputs[1].checked, true);
  const changed = render({ revision: "account-project-state-2", ids: ["provider.codex"] }, first.saved());
  assert.equal(changed.inputs[0].checked, true);
  assert.equal(changed.inputs[1].checked, false);
  assert.doesNotMatch(changed.html, /<nav/);
  assert.match(changed.html, /label\.card\{cursor:pointer\}/);
});

test("connection verification ignores draft checkboxes and pending-host deselection is explicit", () => {
  const page = render({ revision: "r" });
  page.elements.get("verify")!.onclick!();
  assert.equal(page.messages.at(-1).action, "verify");
  assert.equal(page.messages.at(-1).hosts, undefined);
  page.receive({ state: "failed", hosts: [{ host: "codex", ready: true, pending: false }, { host: "claude-code", ready: false, pending: true }] });
  const pending = page.elements.get("host-status")!.children[1] as any;
  assert.match(pending.textContent, /Extension installation\/configuration pending/);
  const remove = pending.children[1];
  remove.onclick();
  assert.equal(page.messages.at(-1).action, "deselectHost");
  assert.equal(page.messages.at(-1).host, "claude-code");
  page.receive({ state: "failed", hosts: [{ host: "codex", ready: false }, { host: "claude-code", ready: false, pending: true }] });
  assert.equal((page.elements.get("host-status")!.children[1] as any).children.length, 0);
  page.receive({ state: "failed", hosts: [{ host: "claude-code", ready: false, pending: true }] });
  const lastPending = page.elements.get("host-status")!.children[0] as any;
  lastPending.children[1].onclick();
  assert.equal(page.messages.at(-1).action, "deselectHost");
  assert.equal(page.messages.at(-1).host, "claude-code");
});

test("partial setup distinguishes ready assistants from Copilot onboarding and offers the native action", () => {
  for (const locale of ["en", "he"]) {
    const page = render({ revision: "r" }, undefined, locale);
    page.receive({ state: "failed", error: capabilityMessage("provider_installation_pending", locale), hosts: [
      { host: "codex", ready: true, pending: false }, { host: "claude-code", ready: true, pending: false }, { host: "github-copilot", ready: false, pending: true },
    ] });
    assert.match(page.elements.get("failure-banner")!.textContent, locale === "he" ? /אפשר להשתמש/ : /can use/);
    assert.equal(page.elements.get("connection-help")!.hidden, false);
    assert.equal(page.elements.get("done")!.hidden, true, "Partial setup must not claim overall completion");
    assert.equal(page.elements.get("verify")!.hidden, false);
    const rows = page.elements.get("host-status")!.children as any[];
    assert.match(rows[0].textContent, /verified/);
    assert.match(rows[2].textContent, /Needs setup in this VS Code profile/);
    rows[2].children[1].onclick();
    assert.equal(page.messages.at(-1).action, "configureCopilot");
    page.receive({ state: "completed", hosts: [{ host: "github-copilot", ready: true, pending: false }] });
    assert.equal((page.elements.get("host-status")!.children[0] as any).children.length, 0);
  }
});

test("errors are localized safe messages and host consent never includes an unselected host", () => {
  assert.match(capabilityMessage("provider_installation_pending", "en"), /Reload VS Code/);
  assert.match(capabilityMessage("provider_installation_pending", "he"), /Reload VS Code/);
  assert.doesNotMatch(capabilityMessage(Error("secret-token-sensitive-path"), "he"), /secret|token|path/);
  assert.match(hostConsentText(["claude-code"], "en"), /Claude account/);
  assert.doesNotMatch(hostConsentText(["claude-code"], "en"), /Codex|ChatGPT/);
  assert.match(hostConsentText(["codex"], "en"), /ChatGPT/);
  assert.doesNotMatch(hostConsentText(["codex"], "en"), /Claude/);
  assert.equal(hostConsentText([], "he"), "");
});

test("English diagnostics identify each agent and never infer its account login from tool readiness", () => {
  const fault = capabilityMessage("codex_mcp_ownership_conflict", "he");
  assert.match(fault, /^Codex:/);
  assert.match(fault, /ownership record is missing or does not match/);
  assert.match(fault, /not a Codex sign-in error/);
  assert.doesNotMatch(fault, /[\u0590-\u05ff]/);
  for (const [id, name] of [["codex", "Codex"], ["claude-code", "Claude Code"]]) {
    for (const phase of ["installation-or-configuration-started;external-extension-may-be-retained", "configured-native-approval-pending"]) {
      const text = capabilityEffectMessage(`provider:${id}:${phase}`, "he");
      assert.ok(text.startsWith(`${name}:`));
      assert.doesNotMatch(text, /[\u0590-\u05ff]/);
    }
  }
  assert.match(capabilityEffectMessage("managed-rollback-requires-repair", "he"), /Some setup changes may remain/);
  const page = render({ revision: "r" }, undefined, "he");
  page.receive({ state: "failed", error: fault, hosts: [{ host: "codex", ready: false, pending: false }] });
  assert.equal((page.elements.get("host-status")!.children[0] as any).textContent, "Codex — Local setup check has not passed — see Installation details");
  assert.equal(page.elements.get("connection-help")!.hidden, true, "Configuration errors must not suggest signing in to fix them");
  page.receive({ state: "completed", hosts: [{ host: "codex", ready: true, pending: false }] });
  assert.equal((page.elements.get("host-status")!.children[0] as any).textContent, "Codex — Local tools and MCP configuration verified");
  assert.equal(page.elements.get("connection-help")!.hidden, false);
  assert.match(page.html, /פתח את חלון השיחה של הסוכן שבחרת/);
  assert.match(page.html, /EditorLM אינו בודק את חשבון הסוכן/);
  assert.match(page.html, /אין צורך להתחבר שוב/);
});

test("fresh setup loads its catalog while missing initialized or malformed state fails closed", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-fresh-capability-setup-"));
  try {
    let catalogLoads = 0;
    const provider = { category: "provider" } as CapabilityRelease;
    const first = await loadCapabilitySetupModel(root, "account-1", async () => {
      catalogLoads++;
      return [provider];
    });
    assert.equal(catalogLoads, 1);
    assert.deepEqual(first.catalog, [provider]);
    assert.deepEqual(first.defaults.ids, []);
    assert.equal(first.defaults.maintenance, false);
    assert.match(first.defaults.revision, /^[a-f0-9]{64}$/);
    await assert.rejects(loadCapabilitySetupModel(root, "account-1", async () => []),
      (error: any) => error.code === (process.platform === "linux" ? "capability_platform_unavailable" : "capability_catalog_unavailable"));

    await mkdir(join(root, ".editorlm"), { recursive: true });
    await writeFile(join(root, ".editorlm", "PROJECT_MAP.md"), "# Existing EditorLM project\n", "utf8");
    let existingCatalogLoads = 0;
    await assert.rejects(loadCapabilitySetupModel(root, "account-1", async () => {
      existingCatalogLoads++;
      return [provider];
    }), (error: any) => error.code === "capability_state_repair_required");
    assert.equal(existingCatalogLoads, 0);
    await rm(join(root, ".editorlm", "PROJECT_MAP.md"));

    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await writeFile(join(root, ".editorlm", "state", "capabilities.json"), "{broken", "utf8");
    await assert.rejects(readCapabilitySetupDefaults(root, "account-1"),
      (error: any) => error.code === "capability_state_repair_required");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("partial setup has a persistent completion action and preserves selections until confirmation", () => {
  for (const locale of ["he", "en"]) {
    const page = render({ incompleteSetup: true, ids: ["provider.codex"], conversation: "Hebrew", artifact: "French" }, undefined, locale);
    assert.match(page.html, /id="partial-setup"[^>]*role="alert"/);
    assert.equal(page.elements.get("choices")!.hidden, true);
    assert.equal(page.elements.get("install")!.disabled, true);
    page.submit();
    assert.equal(page.messages.length, 1); // ready only
    page.elements.get("complete-setup")!.onclick!();
    assert.equal(page.messages.length, 1); // Showing choices never starts an install.
    assert.equal(page.elements.get("choices")!.hidden, false);
    assert.equal(page.elements.get("install")!.disabled, false);
    page.submit();
    assert.equal(page.messages.at(-1).action, "install");
    assert.equal(page.messages.at(-1).conversation, "Hebrew");
    assert.equal(page.messages.at(-1).artifact, "French");
    const welcome = getWelcomeHtml({ workspaceOpen: true, workspaceTrusted: true, initialized: false, incompleteSetup: true, accountState: "active", interfaceLocale: locale });
    assert.match(welcome, /role="alert"/);
    assert.ok(welcome.includes(locale === "he" ? "השלמת ההגדרה" : "Complete setup"));
    assert.match(welcome, /data-command="open-setup"/);
  }
});

test("settings-only setup loads choices without treating other damaged project records as fresh", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-partial-setup-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "Keep these instructions");
    await refreshManagedProjectShell(root);
    await assert.rejects(readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md")), { code: "ENOENT" });
    await mkdir(join(root, ".editorlm"));
    const settings = buildProjectSettingsMarkdown({ conversation: "Hebrew", artifact: "French", layoutVersion: 1 });
    await writeFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), settings);
    const model = await loadCapabilitySetupModel(root, "account", async () => [{ category: "provider" } as CapabilityRelease]);
    assert.equal(model.defaults.incompleteSetup, true);
    assert.equal(model.defaults.firstRun, true);
    assert.equal(model.defaults.conversation, "Hebrew");
    assert.equal(model.defaults.artifact, "French");
    assert.equal(await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8"), settings);
    await writeFile(join(root, ".editorlm", "index.sqlite"), "Existing data");
    await assert.rejects(readCapabilitySetupDefaults(root, "account"), /capability_state_repair_required/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("first-run choices are sent for durable storage on edit, without installing or choosing a folder", () => {
  const page = render({ preProject: true, revision: "owner-scope", ids: [] });
  assert.ok(!page.messages.some(message => message.action === "saveDraft"));
  for (const input of page.inputs) input.checked = true;
  page.elements.get("interface")!.value = "he";
  page.elements.get("conversation")!.value = "Hebrew";
  page.elements.get("artifact")!.value = "French";
  page.change("interface");
  const saved = JSON.parse(JSON.stringify(page.messages.at(-1)));
  assert.equal(saved.action, "saveDraft");
  assert.equal(saved.locale, "he");
  assert.deepEqual(saved.hosts, ["provider.codex", "provider.claude-code", "provider.github-copilot"]);
  assert.ok(!page.messages.some(message => ["install", "chooseProject", "confirmSetup"].includes(message.action)));
  const reopened = render({ preProject: true, revision: saved.revision, ids: saved.ids,
    conversation: saved.conversation, artifact: saved.artifact }, undefined, saved.locale);
  assert.deepEqual(reopened.inputs.map(input => input.checked), [true, true, true]);
  assert.equal(reopened.elements.get("interface")!.value, "he");
  assert.equal(reopened.elements.get("artifact")!.value, "French");
  for (const input of reopened.inputs) input.checked = false;
  reopened.change("artifact");
  assert.equal(reopened.messages.at(-1).hosts.length, 0);
});


test("preinstalled cloud agents are described as setup rather than new installation", () => {
  const page = render({ preinstalledAgents: true });
  assert.match(page.html, /Apply setup/);
  assert.ok(!page.html.includes("Ready to install?"));
  page.receive({ state: "applying" });
  assert.equal(page.elements.get("status")!.textContent, "Applying settings and preparing assistant tools…");
  page.receive({ state: "completed", hosts: [] });
  assert.equal(page.elements.get("status")!.textContent, "Setup complete. Local tools and MCP settings verified.");
});


test("cloud settings in an open folder save personal defaults before any apply action", () => {
  const page = render({ preinstalledAgents: true, saveUserDefaults: true, userDefaultsRevision: "account-hash", revision: "project-hash" });
  page.change("conversation");
  const saved = page.messages.at(-1);
  assert.equal(saved.action, "saveDraft");
  assert.equal(saved.userDefaultsRevision, "account-hash");
  assert.equal(saved.revision, "project-hash");
  assert.deepEqual(JSON.parse(JSON.stringify(saved.hosts)), ["provider.codex", "provider.claude-code", "provider.github-copilot"]);
  assert.ok(!page.messages.some(message => message.action === "install"));
});


test("catalog failures retain saved Hebrew choices and leave settings and host registration unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-saved-settings-failure-"));
  try {
    await writeProjectCapabilities(root, { schemaVersion: 1, hosts: ["codex", "claude-code", "github-copilot"], enabled: {}, pendingReload: false });
    const settings = buildProjectSettingsMarkdown({ conversation: "Hebrew", artifact: "Hebrew", layoutVersion: 2 });
    await writeFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), settings);
    const capabilities = await readFile(join(root, ".editorlm", "state", "capabilities.json"), "utf8");
    let known: Parameters<typeof capabilitySetupHtml>[3] | undefined;
    await assert.rejects(loadCapabilitySetupModel(root, "owner", async () => { throw Error("catalog unavailable"); }, local => { known = local; }), /catalog unavailable/);
    assert.equal(known?.conversation, "Hebrew"); assert.equal(known?.artifact, "Hebrew");
    const page = render(known, undefined, "he", "catalog unavailable");
    assert.equal(page.elements.get("conversation")!.value, "Hebrew");
    assert.equal(page.elements.get("artifact")!.value, "Hebrew");
    assert.equal(page.elements.get("install")!.disabled, true);
    assert.deepEqual(page.inputs.map(input => input.checked), [true, true, true]);
    assert.equal(await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8"), settings);
    assert.equal(await readFile(join(root, ".editorlm", "state", "capabilities.json"), "utf8"), capabilities);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cloud setup always prepares all agents while preserving languages and optional packages", () => {
  const providers = ["provider.codex", "provider.claude-code", "provider.github-copilot"];
  const release = (id: string, category: CapabilityRelease["category"]): CapabilityRelease => ({
    schemaVersion: 1, keyId: "fixture", id, version: "1.4.0", category, minimumClientVersion: "1.4.0",
    defaultLocale: "en", locales: { en: { title: id, description: id } }, targets: [], dependencies: [], components: [], assets: [],
  });
  const catalog = [...providers.map(id => release(id, "provider")), release("medical.il-disability", "expertise")];
  for (const locale of ["en", "he"]) for (const maintenance of [false, true]) {
    const page = render({ preinstalledAgents: true, maintenance, revision: "r" },
      { revision: "r", ids: ["provider.codex", "medical.il-disability"], conversation: "Hebrew", artifact: "French" }, locale, "", catalog);
    assert.doesNotMatch(page.html, /name="provider"|Choose your AI assistant|בחר את סוכן ה־AI/);
    assert.match(page.html, /name="expertise"/);
    assert.equal(page.elements.get("agent-visibility")!.hidden, true);
    assert.equal(page.elements.get("install")!.disabled, false);
    page.submit();
    const submitted = JSON.parse(JSON.stringify(page.messages.at(-1)));
    assert.deepEqual(submitted.hosts, providers);
    assert.deepEqual(submitted.ids, [...providers, "medical.il-disability"]);
    assert.equal(submitted.conversation, "Hebrew");
    assert.equal(submitted.artifact, "French");
    assert.ok(!page.messages.some(message => message.action === "openAgentExtension"));
    page.receive({ state: "completed", hosts: providers.map(id => ({ host: id.slice(9), ready: true, pending: false })) });
    assert.equal(page.elements.get("failure-banner")!.hidden, true);
  }
});

test("selected desktop agents show installation progress in the existing settings form", () => {
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  const agents = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "session.json";
    process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = "anthropic.claude-code";
    const providers: CapabilityRelease[] = ["codex", "claude-code"].map(host => ({schemaVersion:1, keyId:"fixture",
      id:`provider.${host}`, version:"1.4.0", category:"provider", minimumClientVersion:"1.4.0", defaultLocale:"en",
      locales:{en:{title:host,description:"Assistant"}}, targets:[], dependencies:[], components:[], assets:[]}));
    for (const locale of ["en","he"]) {
      const page = render({maintenance:true,ids:["provider.claude-code"]}, undefined, locale, "", providers);
      assert.doesNotMatch(page.html, /(?:Version|גרסה) 1\.4\.0/);
      assert.doesNotMatch(page.html, /data-focus-host="codex"/);
      assert.match(page.html, /data-focus-host="claude-code"/);
      const he = locale === "he";
      const confirm = (hosts: Parameters<typeof setupConfirmationText>[2], totalBytes = 0) =>
        setupConfirmationText({releases:providers,totalBytes}, "project", hosts, locale).summary;
      const sizeHint = he ? /מאות מגה־בייט/ : /several hundred MB/;
      assert.match(confirm(["codex"]), sizeHint);
      const approved = setupConfirmationText({releases:providers,totalBytes:0}, "project", [], locale, {
        hosts:["codex"], settings:{conversation:"English",artifact:"English",ocrLanguages:["eng"]}
      });
      assert.match(approved.summary, sizeHint);
      assert.doesNotMatch(approved.summary, /ChatGPT/);
      assert.match(approved.details, he ? /קבצי החבילות בלבד · 0 בתים/ : /Package files only · 0 bytes/);
      assert.doesNotMatch(confirm(["codex"]), /No package files|אין הורדה/);
      assert.match(confirm(["codex"]), /ChatGPT/);
      assert.match(confirm(["codex"], 2350000), /2.4 MB/);
      assert.doesNotMatch(confirm(["claude-code"]), sizeHint);
      assert.doesNotMatch(confirm(["github-copilot"]), sizeHint);
      process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = "";
      assert.doesNotMatch(confirm(["codex"]), sizeHint);
      process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = "anthropic.claude-code";
      const title = he ? "מכינים את Codex" : "Setting up Codex";
      const audio = title + " · " + assistantProgressText("audio", 99, he);
      page.receive({state:"applying",agentProgress:audio});
      assert.equal(page.elements.get("status")!.textContent, he ? "מכינים את Codex · התקנת רכיב הקול" : "Setting up Codex · Preparing audio support");
      for (const [step, percent, expected] of [
        ["downloading", 43, he ? "מורידים 43%" : "Downloading 43%"],
        ["retrying", 99, he ? "מנסים שוב" : "Retrying"],
        ["retry-download", 3, he ? "מורידים שוב 3%" : "Retrying download 3%"],
        ["connecting", undefined, he ? "מתחברים" : "Connecting"],
        ["downloading", undefined, he ? "מורידים" : "Downloading"],
        ["extracting", NaN, he ? "מחלצים" : "Extracting"],
        ["unknown 99%", 99, he ? "מתקינים" : "Installing"],
      ] as const) {
        page.receive({state:"applying",agentProgress:title + " · " + assistantProgressText(step, percent, he)});
        assert.equal(page.elements.get("status")!.textContent, title + " · " + expected);
      }
      const line = title + " · " + assistantProgressText("extracting", 47, he);
      assert.equal(line, he ? "מכינים את Codex · מחלצים 47%" : "Setting up Codex · Extracting 47%");
      page.receive({state:"applying",agentProgress:line});
      assert.equal(page.elements.get("status")!.textContent,line);
      page.receive({state:"completed",hosts:[]});
      assert.notEqual(page.elements.get("status")!.textContent,line);
      assert.equal(page.elements.get("agent-visibility")!.hidden,true);
    }
  } finally {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE; else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
    if (agents === undefined) delete process.env.EDITORLM_DESKTOP_SELECTED_AGENTS; else process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = agents;
  }
});

test("desktop project settings show installed assistants, open each one and link Office, without changing the selection logic", () => {
  const providers: CapabilityRelease[] = ["codex", "claude-code"].map(host => ({ schemaVersion: 1, keyId: "fixture", id: `provider.${host}`, version: "1.4.0", category: "provider",
    minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: host, description: "Assistant" } }, targets: [], dependencies: [], components: [], assets: [] }));
  const saved = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "session.json";
    // The real desktop path: an existing project, agents not marked preinstalled (that flag belongs to the cloud).
    for (const locale of ["en", "he"]) {
      const html = capabilitySetupHtml(providers, "", locale, { maintenance: true }, "win32");
      assert.match(html, locale === "he" ? /החל הגדרות/ : /Apply settings/);
      assert.match(html, locale === "he" ? /גרסה <bdi dir="ltr">1\.4\.0<\/bdi>/ : /Version 1\.4\.0/);
      assert.match(html, locale === "he" ? /<h2>הסוכנים<\/h2>/ : /<h2>Assistants<\/h2>/);
      assert.match(html, locale === "he" ? /מותקן\. ההתחברות לחשבון [^<]+ בחלון השיחה/ : /Installed\. Sign in to your/);
      assert.match(html, /data-focus-host="codex"/);
      assert.match(html, /data-focus-host="claude-code"/);
      assert.match(html, /id="office-settings-button"/);
      assert.match(html, /name="provider" value="provider\.codex"/, "the selection checkboxes stay");
      assert.match(html, /const fixedProviders=\[\]/, "selection logic is unchanged");
    }
    assert.doesNotMatch(capabilitySetupHtml(providers, "", "en", { preProject: true }, "win32"), /data-focus-host="|id="office-settings-button"/);
    delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    assert.doesNotMatch(capabilitySetupHtml(providers, "", "en", { maintenance: true }, "win32"), /data-focus-host="|id="office-settings-button"/);
  } finally {
    if (saved === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE; else process.env.EDITORLM_DESKTOP_SESSION_FILE = saved;
  }
});


test("Mac launch preferences preserve a separate project draft on cancel, failure, save and reopen", () => {
  const saved = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "test-session.json";
    const providers = ["provider.codex", "provider.claude-code", "provider.github-copilot"];
    const catalog = providers.map(id => ({schemaVersion:1, keyId:"fixture", minimumClientVersion:"1.4.0", targets:[], dependencies:[],
      components:[], assets:[], id, category:"provider", version:"1.4.0", defaultLocale:"en",
      locales:{en:{title:id, description:"Assistant"}}} as CapabilityRelease));
    const defaults = {maintenance:true, ids:[providers[0]], artifact:"French", revision:"r",
      startupAgentIds:[providers[1], providers[0]]};
    for (const locale of ["en", "he"]) {
      const page = render(defaults, undefined, locale, "", catalog, "darwin");
      const mode = page.elements.get("startup-mode")!, apply = page.elements.get("install")!;
      const toggle = () => { mode.checked = !mode.checked; page.change(mode.id); };
      const checked = () => page.inputs.map(box => box.checked);
      assert.equal(mode.checked, false);
      page.inputs[2].checked = true;
      page.change("artifact");
      const draft = JSON.stringify(page.saved());
      toggle();
      assert.deepEqual(checked(), [true,true,false]);
      assert.match(apply.textContent, /next launch|לפתיחה הבאה/);
      for (const input of page.inputs) input.checked = false;
      page.change("artifact");
      assert.equal(apply.disabled, true);
      page.submit();
      assert.equal(page.messages.length, 1); // ready only
      assert.equal(JSON.stringify(page.saved()), draft);
      const reopened = render(defaults, page.saved(), locale, "", catalog, "darwin");
      assert.equal(reopened.elements.get("startup-mode")!.checked, false);
      assert.deepEqual(reopened.inputs.map(input => input.checked), [true,false,true]);
      toggle();
      assert.deepEqual(checked(), [true,false,true]);
      toggle();
      assert.deepEqual(checked(), [true,true,false]);
      for (const startupResult of ["consent","missing","busy","changed","saved","saved"]) {
        page.submit();
        const count: number = page.messages.length;
        page.submit();
        assert.equal(page.messages.length, count);
        assert.equal(page.elements.get("choices")!.disabled,true);
        assert.deepEqual(JSON.parse(JSON.stringify(page.messages.at(-1))), {
          action:"saveStartupAgents",confirmed:true,hosts:defaults.startupAgentIds,revision:"r"
        });
        page.receive({startupResult,startupHostIds:[providers[1],providers[2],"external.invalid"]});
        const status = page.elements.get("startup-note")!.textContent;
        assert.ok(status.length);
        assert.doesNotMatch(status,/external.invalid|GitHub Copilot|\{names\}/);
        if (startupResult === "saved") assert.match(status,/Claude Code.*Codex/);
        if (["missing","consent"].includes(startupResult)) {
          assert.match(status,/Claude Code/);
          assert.doesNotMatch(status,/Codex/);
        }
        assert.equal(JSON.stringify(page.saved()),draft);
        if (startupResult === "saved") {
          assert.deepEqual(checked(), [true,false,true]);
          assert.equal(mode.checked,false);
          assert.equal(apply.textContent,"Apply settings");
          toggle();
        } else assert.equal(mode.checked,true);
      }
      toggle();
      assert.equal(page.messages.some(m => ["install","saveDraft"].includes(m.action)),false);
      page.submit();
      assert.equal(page.messages.at(-1).action, "install");
      assert.deepEqual([...page.messages.at(-1).ids],[providers[0],providers[2]]);
      assert.equal(page.messages.at(-1).artifact,"French");
      const single = render(defaults,undefined,locale,"",catalog,"darwin");
      single.elements.get("startup-mode")!.checked=true;
      single.change("startup-mode");
      single.inputs[0].checked=false;
      single.change("artifact");
      single.submit();
      single.receive({startupResult:"saved"});
      const result=single.elements.get("startup-note")!.textContent;
      assert.match(result,locale === "he" ? /נכין את .*Claude Code/ : /will prepare .*Claude Code/);
      assert.doesNotMatch(result,/Codex|יוכנו/);
    }
    for (const platform of ["win32", "linux"]) assert.doesNotMatch(
      capabilitySetupHtml(catalog, "", "en", defaults, platform), /id="startup-mode"/);
    assert.doesNotMatch(capabilitySetupHtml(catalog.slice(0,1), "", "en", defaults, "darwin"), /id="startup-mode"/);
    delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    assert.doesNotMatch(capabilitySetupHtml(catalog, "", "en", defaults, "darwin"), /id="startup-mode"/);
  } finally {
    if (saved === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE; else process.env.EDITORLM_DESKTOP_SESSION_FILE = saved;
  }
});

test("shared project settings explain unavailable saved assistants and block Apply and Reinstall", () => {
  const saved = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  try {
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "test-session.json";
    for (const locale of ["en", "he"]) {
      const catalog = ["provider.codex", "provider.claude-code", "provider.github-copilot"].map(id => ({ schemaVersion: 1, keyId: "fixture", minimumClientVersion: "1.4.0", targets: [], dependencies: [], components: [], assets: [], id, category: "provider", version: "1.4.0", defaultLocale: "en", locales: { en: { title: id, description: "Assistant" } } } as CapabilityRelease));
      const page = render({ maintenance: true, ids: ["provider.codex", "provider.github-copilot"] }, undefined, locale, "", catalog);
      assert.match(page.html, locale === "he" ? /כדי לשמור את ההגדרות המשותפות/ : /preserve its shared settings/);
      assert.equal(page.elements.get("install")!.disabled, true);
      assert.equal(page.repair.disabled, true);
      page.submit(); page.repair.onclick!();
      page.receive({status: "An unrelated service error"});
      assert.equal(page.repair.disabled, true);
      page.submit(); page.repair.onclick!();
      assert.ok(!page.messages.some(message => ["install", "repair"].includes(message.action)));
    }
  } finally {
    if (saved === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE; else process.env.EDITORLM_DESKTOP_SESSION_FILE = saved;
  }
});

test("Desktop transcription order is an independent explicit save, confined to existing project settings", () => {
  const original = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  const defaults = { maintenance: true, revision: "r", transcriptionFirst: "openai" as const };
  try {
    delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    assert.doesNotMatch(capabilitySetupHtml([], "", "en", defaults), /saveTranscriptionOrder|id="transcription-order"/);
    process.env.EDITORLM_DESKTOP_SESSION_FILE = "fixture";
    for (const variant of [{ maintenance: false }, { preProject: true }, { incompleteSetup: true },
      { saveUserDefaults: true }, { reviewToken: "other" }, { revision: undefined }, { transcriptionFirst: undefined }]) {
      assert.doesNotMatch(capabilitySetupHtml([], "", "en", { ...defaults, ...variant }), /saveTranscriptionOrder|id="transcription-order"/);
    }
    for (const locale of ["en", "he"]) for (const platform of ["win32", "darwin"]) {
      const page = render(defaults, undefined, locale, "", [], platform);
      const first = page.elements.get("transcription-first")!, save = page.elements.get("save-transcription-order")!;
      assert.match(page.html, /<button type="button" id="save-transcription-order"/);
      assert.match(page.html, /OpenAI<\/option><option value="azure">Microsoft Azure Speech/);
      assert.match(page.html, locale === "he" ? /בכל בקשת תמלול בוחרים ספק/ : /Choose a provider for each request/);
      assert.equal(first.value, "openai");
      assert.equal(save.disabled, true);
      const originalState = JSON.stringify(page.saved());
      first.value = "azure";
      let stopped = false;
      first.onchange!({ stopPropagation: () => { stopped = true; } });
      assert.equal(stopped, true);
      assert.equal(save.disabled, false);
      assert.deepEqual(page.messages.map(item => item.action), ["ready"]);
      assert.equal(JSON.stringify(page.saved()), originalState);
      save.onclick!();
      page.submit();
      save.onclick!();
      assert.deepEqual(JSON.parse(JSON.stringify(page.messages)), [
        { action: "ready" },
        { action: "saveTranscriptionOrder", revision: "r", previous: "openai", provider: "azure" },
      ]);
      page.receive({ transcriptionSaved: false });
      assert.equal(save.disabled, false);
      save.onclick!();
      page.receive({ transcriptionSaved: true });
      assert.equal(save.disabled, true);
      assert.equal(first.disabled, false);
      assert.equal(page.elements.get("transcription-note")!.textContent, locale === "he" ? "הסדר נשמר." : "Order saved.");
      assert.equal(JSON.stringify(page.saved()), originalState);
      page.change("conversation");
      page.submit();
      assert.equal(page.messages.filter(message => message.action === "saveTranscriptionOrder").length, 2);
      assert(!Object.hasOwn(page.messages.at(-1), "provider"));
      assert(!Object.hasOwn(page.messages.at(-1), "transcriptionFirst"));
    }
  } finally {
    if (original === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = original;
  }
});

test("project order follows the current host across a restored form and locks the display selector only during a write", () => {
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  process.env.EDITORLM_DESKTOP_SESSION_FILE = "test-session";
  try {
    const defaults = { revision: "r", documentId: "page", maintenance: true, transcriptionFirst: "openai" as const };
    for (const locale of ["en", "fr", "es", "ar", "he"]) {
      const page = render(defaults, { revision: "r", transcriptionFirst: "azure", "transcription-first": "openai" }, locale);
      const first = page.elements.get("transcription-first")!, save = page.elements.get("save-transcription-order")!;
      const language = page.elements.get("interface")!;
      assert.equal(first.disabled, true);
      page.receive({ documentId: "old", transcriptionFirst: "openai" });
      assert.equal(first.value, "");
      page.receive({ documentId: "page", transcriptionFirst: "azure", transcriptionSaving: false });
      assert.equal(first.value, "azure");
      first.value = "openai";
      first.onchange!({ stopPropagation() {} });
      save.onclick!();
      assert.equal(language.disabled, true);
      language.value = locale === "fr" ? "ar" : "fr";
      page.change("interface");
      assert.equal(language.value, locale);
      assert.deepEqual(page.messages.map(x => x.action), ["ready", "saveTranscriptionOrder"]);
      assert.equal(page.messages.at(-1).previous, "azure");
      page.receive({ documentId: "old", transcriptionSaved: true });
      assert.equal(language.disabled, true);
      page.receive({ documentId: "page", transcriptionSaved: false });
      assert.equal(language.disabled, false);
      assert.equal(save.disabled, false);
      save.onclick!();
      page.receive({ documentId: "page", transcriptionSaved: true, transcriptionFirst: "openai" });
      const restored = render(defaults, page.saved(), locale);
      const order = restored.elements.get("transcription-first")!;
      restored.receive({ documentId: "page", transcriptionFirst: "openai" });
      assert.equal(order.value, "openai");
      order.value = "azure";
      order.onchange!({ stopPropagation() {} });
      restored.elements.get("save-transcription-order")!.onclick!();
      assert.equal(restored.messages.at(-1).previous, "openai");
      restored.receive({ documentId: "page", transcriptionInvalidated: true });
      assert.equal(order.disabled, true);
      assert.equal(order.value, "");
      assert.equal(restored.elements.get("interface")!.disabled, true);
      assert.equal(restored.elements.get("choices")!.disabled, true);
      assert.equal(restored.elements.get("expired-settings")!.hidden, false);
      assert.equal(restored.elements.get("transcription-note")!.textContent, setupText(locale, "transcriptionRefresh"));
      restored.submit();
      restored.change("interface");
      const reopen = restored.elements.get("reopen-settings")!;
      (reopen.onclick as any)({ isTrusted: false });
      assert.equal(restored.messages.at(-1).action, "saveTranscriptionOrder");
      (reopen.onclick as any)({ isTrusted: true });
      assert.equal(JSON.stringify(restored.messages.at(-1)), JSON.stringify({ action: "reopenSettings", documentId: "page" }));
    }
  } finally {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
  }
});

test("a replaced page warns of a pending choice without keeping either provider in the draft", () => {
  const session = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  process.env.EDITORLM_DESKTOP_SESSION_FILE = "test-session";
  try {
    for (const saved of ["azure", "openai"] as const) {
      const pending = saved === "azure" ? "openai" : "azure";
      const defaults = { revision: "r", documentId: "old", maintenance: true, transcriptionFirst: saved };
      const page = render(defaults, undefined, "en");
      page.receive({ documentId: "old", transcriptionFirst: saved });
      const first = page.elements.get("transcription-first")!;
      first.value = pending;
      first.onchange!({ stopPropagation() {} });
      page.change("conversation");
      assert.doesNotMatch(JSON.stringify(page.saved()), /openai|azure/i);
      const restored = render({ ...defaults, documentId: "new", localeRefresh: true }, page.saved(), "fr");
      restored.receive({ documentId: "new", transcriptionFirst: saved });
      assert.equal(restored.elements.get("transcription-first")!.value, saved);
      assert.ok(restored.elements.get("transcription-note")!.textContent);
      assert.equal(restored.elements.get("save-transcription-order")!.disabled, true);
      assert.equal(restored.messages.some(m => m.action === "saveTranscriptionOrder" || m.action === "install"), false);
    }
  } finally {
    if (session === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = session;
  }
});
