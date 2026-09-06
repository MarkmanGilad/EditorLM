import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { loadCapabilitySetupModel, readCapabilitySetupDefaults } from "../src/capabilities/setupDefaults.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { capabilityMessage, hostConsentText, setupConfirmationText } from "../src/ui/capabilityMessages.js";

// Execute the real webview script against a minimal DOM. No VS Code, downloads
// or browser installation; these assertions cover behavior, not visual layout.
function render(defaults: Parameters<typeof capabilitySetupHtml>[3], saved?: unknown, locale = "en", error = "") {
  class Element {
    hidden = false; disabled = false; checked = false; value = ""; type = ""; textContent = "";
    onclick?: () => void;
    children: unknown[] = [];
    constructor(public id = "") {}
    focus() {}
    replaceChildren() { this.children = []; }
    append(...items: unknown[]) { this.children.push(...items); }
  }
  const elements = new Map<string, Element>();
  for (const id of ["project-folder-step", "project-folder-title", "project-folder", "folder-error", "open-project", "folder-back", "sign-out"]) elements.set(id, new Element(id));
  elements.get("project-folder-step")!.hidden = true;
  for (const id of ["interface", "conversation", "artifact", "install", "confirm", "cancel", "retry", "verify", "resume", "choices", "confirmation", "summary", "status", "host-status", "done", "selection-hint", "setup-note", "progress", "connection-help", "technical-details", "technical-section", "diagnostics", "diagnostic-section"]) elements.set(id, new Element(id));
  const inputs = ["provider.codex", "provider.claude-code"].map(value => { const el = new Element(); el.value = value; el.type = "checkbox"; return el; });
  const listeners: Record<string, (event: any) => void> = {};
  const messages: any[] = [];
  const form = {
    querySelectorAll: (selector: string) => selector === "input,select" ? [...inputs, ...["interface", "conversation", "artifact"].map(id => elements.get(id)!)] : inputs.filter(input => input.checked),
    querySelector: () => inputs.find(input => input.checked),
    addEventListener: (name: string, callback: (event: any) => void) => { listeners[name] = callback; },
  };
  let receive!: (event: any) => void;
  let stored = saved;
  const html = capabilitySetupHtml([], error, locale, defaults);
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
  runInNewContext(script, {
    acquireVsCodeApi: () => ({ getState: () => stored, setState: (state: unknown) => { stored = state; }, postMessage: (message: unknown) => messages.push(message) }),
    document: { querySelector: () => form, getElementById: (id: string) => elements.get(id), querySelectorAll: () => [], createElement: () => new Element() },
    window: { addEventListener: (_name: string, callback: typeof receive) => { receive = callback; } },
  });
  return { html, inputs, elements, messages, saved: () => stored, change: (id: string) => listeners.change({ target: elements.get(id) }),
    submit: () => listeners.submit({ preventDefault() {} }), receive: (data: unknown) => receive({ data }) };
}

test("pre-project onboarding explains the folder inline before any explicit folder action", () => {
  const page = render({ revision: "pre-project:account", preProject: true, ids: ["provider.codex"], projectFolder: "C:/Documents/My Project" });
  assert.match(page.html, /Next: name your project folder here/);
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
  assert.equal(page.messages.at(-1).projectFolder, "C:/Documents/My Project");
  assert.deepEqual(Array.from(page.messages.at(-1).hosts), ["provider.codex"]);
  assert.equal(page.elements.get("install")!.disabled, true);
  assert.equal(page.elements.get("sign-out")!.disabled, true);
  const count = page.messages.length;
  page.elements.get("open-project")!.onclick!();
  assert.equal(page.messages.length, count);
  page.receive({ folderError: "Choose an empty folder" });
  assert.equal(page.elements.get("folder-error")!.textContent, "Choose an empty folder");
  assert.equal(page.elements.get("open-project")!.disabled, false);
  assert.equal(page.elements.get("sign-out")!.disabled, false);
  page.elements.get("project-folder")!.value = "C:/Documents/Another Project";
  page.submit(); // Enter from the folder field follows the same explicit action.
  assert.equal(page.messages.at(-1).projectFolder, "C:/Documents/Another Project");
  page.receive({ resumeChoices: true });
  assert.equal(page.elements.get("install")!.disabled, false);
  assert.equal(page.elements.get("project-folder-step")!.hidden, true);
});

test("folder input and logout are localized, and an empty path does not leave setup", () => {
  for (const locale of ["en", "he"]) {
    const page = render({ revision: "pre-project", preProject: true, ids: ["provider.codex"] }, undefined, locale);
    page.submit();
    page.elements.get("open-project")!.onclick!();
    assert.ok(page.elements.get("folder-error")!.textContent);
    assert.equal(page.messages.some(message => message.action === "chooseProject"), false);
    assert.match(page.html, locale === "he" ? /התנתק או החלף חשבון/ : /Sign out/);
    page.elements.get("sign-out")!.onclick!();
    assert.equal(page.messages.at(-1).action, "signOut");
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
  assert.equal(page.elements.get("status")!.textContent, "Please try again");
  assert.equal(page.elements.get("diagnostics")!.textContent, "Local backup retained");
  page.receive({ state: "unexpected-internal-state" });
  assert.equal(page.elements.get("status")!.textContent, "Working…");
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

test("wizard preserves same-revision drafts but canonical state wins after install or account change", () => {
  const first = render({ revision: "account-project-state-1", ids: ["provider.codex"] });
  first.inputs[1].checked = true;
  first.elements.get("interface")!.value = "Hebrew";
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
  assert.match(pending.textContent, /Installation pending/);
  const remove = pending.children[1];
  remove.onclick();
  assert.equal(page.messages.at(-1).action, "deselectHost");
  assert.equal(page.messages.at(-1).host, "claude-code");
  page.receive({ state: "failed", hosts: [{ host: "codex", ready: false }, { host: "claude-code", ready: false, pending: true }] });
  assert.equal((page.elements.get("host-status")!.children[1] as any).children.length, 0);
});

test("errors are localized safe messages and host consent never includes an unselected host", () => {
  assert.match(capabilityMessage("provider_installation_pending", "en"), /Reload VS Code/);
  assert.match(capabilityMessage("provider_installation_pending", "he"), /לטעון מחדש/);
  assert.doesNotMatch(capabilityMessage(Error("secret-token-sensitive-path"), "he"), /secret|token|path/);
  assert.match(hostConsentText(["claude-code"], "en"), /Claude account/);
  assert.doesNotMatch(hostConsentText(["claude-code"], "en"), /Codex|ChatGPT/);
  assert.match(hostConsentText(["codex"], "en"), /ChatGPT/);
  assert.doesNotMatch(hostConsentText(["codex"], "en"), /Claude/);
  assert.equal(hostConsentText([], "he"), "");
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
      (error: any) => error.code === "capability_catalog_unavailable");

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
