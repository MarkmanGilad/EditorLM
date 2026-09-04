import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { loadCapabilitySetupModel, readCapabilitySetupDefaults } from "../src/capabilities/setupDefaults.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { capabilityMessage, hostConsentText } from "../src/ui/capabilityMessages.js";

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
  for (const id of ["interface", "conversation", "artifact", "install", "confirm", "cancel", "retry", "verify", "resume", "choices", "confirmation", "summary", "status", "host-status"]) elements.set(id, new Element(id));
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

test("pre-project onboarding keeps the full choices and continues to folder selection", () => {
  const page = render({ revision: "pre-project:account", preProject: true, ids: ["provider.codex"] });
  assert.match(page.html, /Continue to project folder/);
  assert.match(page.html, /before any package is downloaded/);
  assert.equal(page.inputs[0].checked, true);
  page.submit();
  assert.equal(page.messages.at(-1).action, "chooseProject");
  assert.deepEqual(Array.from(page.messages.at(-1).hosts), ["provider.codex"]);
  assert.equal(page.elements.get("install")!.disabled, true);
  page.receive({ resumeChoices: true });
  assert.equal(page.elements.get("install")!.disabled, false);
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
