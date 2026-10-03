import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { applyCodexQueuePatch, codexQueuePatchPatterns, planCodexPatchFile, type CodexPatchPattern } from "../src/integrations/codexQueuePatch.js";

const fixture: CodexPatchPattern = { before: "return undefined", after: "return { success: true }", required: [] };
const release = codexQueuePatchPatterns.release;
const recovery = codexQueuePatchPatterns.recovery;
const webviewOriginal = [...recovery.required, recovery.before].join("\n");

test("Codex workaround skips outside 26.930 before reading or writing", async () => {
  for (const version of ["26.929.99999", "26.931.0", "26.9300.1", "26.1001.1", "26.930.21537-beta", "", "__proto__", "constructor"])
    assert.equal(await applyCodexQueuePatch("/does-not-exist", version, "win32"), "skipped");
});
test("Codex workaround never applies unverified native platforms", async () => {
  for (const platform of ["darwin", "linux"] as const)
    assert.equal(await applyCodexQueuePatch("/does-not-exist", "26.930.31730", platform), "skipped");
});
test("structural transform preserves surrounding changes and is idempotent", () => {
  const original = "// unrelated newer bundle content\nfunction release(){return undefined;}";
  const result = planCodexPatchFile(Buffer.from(original), fixture)!;
  assert.equal(result.toString(), original.replace(fixture.before, fixture.after));
  assert.equal(planCodexPatchFile(result, fixture), undefined);
  const webview = planCodexPatchFile(Buffer.from(webviewOriginal), recovery)!;
  assert.equal(planCodexPatchFile(webview, recovery), undefined);
});
test("missing, ambiguous, partially duplicated and incompatible structures are refused", () => {
  for (const text of ["unrelated code", fixture.before + fixture.before, fixture.after + fixture.before, fixture.after + fixture.after])
    assert.throws(() => planCodexPatchFile(Buffer.from(text), fixture), /anchor_mismatch/);
  assert.throws(() => planCodexPatchFile(Buffer.from(recovery.before), recovery), /incompatible_structure/);
  assert.throws(() => planCodexPatchFile(Buffer.from([0xff]), fixture), /incompatible_structure/);
});

async function bundleFixture(version: string) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-codex-family-"));
  await fs.mkdir(path.join(root, "out"));
  await fs.mkdir(path.join(root, "webview/assets"), { recursive: true });
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ publisher: "openai", name: "chatgpt", version }));
  await fs.writeFile(path.join(root, "out/extension.js"), release.before);
  await fs.writeFile(path.join(root, "webview/assets/app-initial-new-sub-version.js"), webviewOriginal);
  await fs.writeFile(path.join(root, "webview/assets/app-initial-unrelated.js"), "unrelated module");
  return root;
}
for (const version of ["26.930.0", "26.930.21537", "26.930.31730", "26.930.999999999"]) {
  test(`26.930 family accepts ${version} without a sub-version or bundle-hash allowlist`, async () => {
    const root = await bundleFixture(version);
    try {
      assert.equal(await applyCodexQueuePatch(root, version, "win32"), "applied");
      assert.equal(await fs.readFile(path.join(root, "out/extension.js"), "utf8"), release.after);
      assert.equal(await fs.readFile(path.join(root, "webview/assets/app-initial-new-sub-version.js"), "utf8"), webviewOriginal.replace(recovery.before, recovery.after));
      assert.equal(await applyCodexQueuePatch(root, version, "win32"), "already-applied");
      // Reinstallation can restore one or both vendor files independently.
      await fs.writeFile(path.join(root, "out/extension.js"), release.before);
      assert.equal(await applyCodexQueuePatch(root, version, "win32"), "applied");
      assert.equal(await fs.readFile(path.join(root, "webview/assets/app-initial-unrelated.js"), "utf8"), "unrelated module");
      assert.deepEqual((await fs.readdir(root)).sort(), ["out", "package.json", "webview"]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
}

test("incompatible or ambiguous webview prevents any mutation of the extension bundle", async () => {
  const root = await bundleFixture("26.930.31730");
  const webview = path.join(root, "webview/assets/app-initial-new-sub-version.js");
  try {
    await fs.writeFile(webview, recovery.before);
    await assert.rejects(applyCodexQueuePatch(root, "26.930.31730", "win32"), /incompatible_structure/);
    assert.equal(await fs.readFile(path.join(root, "out/extension.js"), "utf8"), release.before);
    await fs.writeFile(webview, "incompatible upstream implementation");
    await assert.rejects(applyCodexQueuePatch(root, "26.930.31730", "win32"), /ambiguous_bundle/);
    await fs.writeFile(webview, webviewOriginal);
    await fs.writeFile(path.join(root, "webview/assets/app-initial-duplicate.js"), webviewOriginal);
    await assert.rejects(applyCodexQueuePatch(root, "26.930.31730", "win32"), /ambiguous_bundle/);
    assert.equal(await fs.readFile(path.join(root, "out/extension.js"), "utf8"), release.before);
    assert.deepEqual((await fs.readdir(root)).sort(), ["out", "package.json", "webview"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("registration must match the installed vendor identity and exact manifest version", async () => {
  const root = await bundleFixture("26.930.31730");
  try {
    assert.equal(await applyCodexQueuePatch(root, "26.930.21537", "win32"), "skipped");
    for (const manifest of [{ publisher: "other", name: "chatgpt" }, { publisher: "openai", name: "other" }]) {
      await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ ...manifest, version: "26.930.31730" }));
      assert.equal(await applyCodexQueuePatch(root, "26.930.31730", "win32"), "skipped");
    }
    assert.equal(await fs.readFile(path.join(root, "out/extension.js"), "utf8"), release.before);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
async function integrationHarness() {
  const state = { trusted: true, version: undefined as string | undefined, calls: [] as string[], notices: 0,
    changed: () => {}, trustGranted: () => {}, release: undefined as (() => void) | undefined };
  const exports: { registerCodexQueuePatch?: (context: { subscriptions: unknown[] }) => void } = {};
  const source = await fs.readFile(path.join(__dirname, "../src/integrations/codexQueuePatchIntegration.js"), "utf8");
  runInNewContext(source, { exports, console, require: (name: string) => {
    if (name === "vscode") return {
      workspace: { get isTrusted() { return state.trusted; }, onDidGrantWorkspaceTrust: (fn: () => void) => { state.trustGranted = fn; } },
      extensions: { getExtension: () => state.version ? { extensionPath: "fixture", packageJSON: { version: state.version } } : undefined,
        onDidChange: (fn: () => void) => { state.changed = fn; } },
      window: { showInformationMessage: async () => { state.notices++; } },
    };
    if (name === "./codexQueuePatch.js") return { applyCodexQueuePatch: async (_root: string, version: string) => {
      state.calls.push(version);
      await new Promise<void>(resolve => { state.release = resolve; });
      return "already-applied";
    } };
    if (name === "../ui/interfaceLocale.js") return { getInterfaceLocale: () => "en" };
    throw new Error(`Unexpected import: ${name}`);
  } });
  exports.registerCodexQueuePatch!({ subscriptions: [] });
  return state;
}
const flushIntegration = () => new Promise<void>(resolve => setImmediate(resolve));

test("late Codex installation and workspace trust each trigger the patch check", async () => {
  const state = await integrationHarness();
  assert.deepEqual(state.calls, []);
  state.trusted = false;
  state.version = "26.930.31730";
  state.changed();
  assert.deepEqual(state.calls, []);
  state.trusted = true;
  state.trustGranted();
  assert.deepEqual(state.calls, ["26.930.31730"]);
  state.release!();
  await flushIntegration();
  assert.equal(state.notices, 0);
});

test("a Codex update during a patch check is checked again after the active operation", async () => {
  const state = await integrationHarness();
  state.version = "26.930.21537";
  state.changed();
  state.version = "26.930.31730";
  state.changed();
  state.changed();
  assert.deepEqual(state.calls, ["26.930.21537"]);
  state.release!();
  await flushIntegration();
  assert.deepEqual(state.calls, ["26.930.21537", "26.930.31730"]);
  state.release!();
  await flushIntegration();
  assert.equal(state.calls.length, 2);
});
