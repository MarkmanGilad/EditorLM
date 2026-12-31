import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configureEditorLmCopilotDefault } from "../src/ui/copilotDefault.js";

test("Copilot default is restricted to the named independent EditorLM profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-copilot-default-"));
  const registryPath = join(root, "User", "globalStorage", "storage.json");
  const editorStorage = join(root, "User", "globalStorage", "editorlm.editorlm");
  let writes = 0;
  const settings = { profileId: "editorlm-id", globalValue: undefined as boolean | undefined, applyToAllProfiles: [] as unknown,
    update: async () => { writes++; } };
  try {
    await mkdir(join(root, "User", "globalStorage"), { recursive: true });
    const defaultSettings = join(root, "User", "settings.json");
    const original = '{"chat.disableAIFeatures":false,"editor.fontSize":18}';
    await writeFile(defaultSettings, original);
    await writeFile(registryPath, JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }, { location: "other-id", name: "Work" }] }));
    assert.equal(await configureEditorLmCopilotDefault(editorStorage, settings), true);
    assert.equal(writes, 1);
    // Every window uses this shared path. Only an active, independent EditorLM
    // profile marker permits the write; another profile's mere existence does not.
    for (const profileId of [undefined, "", "other-id", "missing-id", "../editorlm-id"]) {
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, { ...settings, profileId }), false);
    }
    for (const storage of [join(root, "OtherUser", "globalStorage", "editorlm.editorlm"),
      join(root, "User", "profiles", "other-id", "globalStorage", "editorlm.editorlm"),
      join(root, "User", "profiles", "missing-id", "globalStorage", "editorlm.editorlm")]) {
      assert.equal(await configureEditorLmCopilotDefault(storage, settings), false);
    }
    for (const globalValue of [false, true]) {
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, { ...settings, globalValue }), false);
    }
    for (const applyToAllProfiles of [["chat.disableAIFeatures"], ["editorlm.installationProfileId"], "invalid"]) {
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, { ...settings, applyToAllProfiles }), false);
    }
    for (const profiles of [[], [{ location: "editorlm-id", name: "EditorLM", useDefaultFlags: { settings: true } }],
      [{ location: "editorlm-id", name: "Work" }], [{ location: "editorlm-id", name: "EditorLM" }, { location: "editorlm-id", name: "EditorLM" }]]) {
      await writeFile(registryPath, JSON.stringify({ userDataProfiles: profiles }));
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, settings), false);
    }
    await writeFile(registryPath, "invalid JSON");
    assert.equal(await configureEditorLmCopilotDefault(editorStorage, settings), false);
    assert.equal(writes, 1);
    assert.equal(await readFile(defaultSettings, "utf8"), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Copilot startup changes only its setting, not external agents or the sidebar", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const start = source.indexOf('if (desktopAgentSelected(copilotAgentHost) && context.globalStorageUri.scheme === "file")');
  const end = source.indexOf("const closeWelcomeTimer", start);
  const block = source.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.match(block, /chat\.update\("disableAIFeatures", false, vscode\.ConfigurationTarget\.Global\)/);
  assert.doesNotMatch(block, /executeCommand|uninstall|disableExtension|close.*[Ss]idebar|openai\.chatgpt|anthropic\.claude-code/);
});

test("explicit profile settings remain unchanged even without the startup marker", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-copilot-migration-"));
  try {
    await mkdir(join(root, "User/globalStorage"), { recursive: true });
    await writeFile(join(root, "User/globalStorage/storage.json"), JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }] }));
    const storage = join(root, "User/globalStorage/editorlm.editorlm");
    let writes = 0, migrated = false;
    const settings = { profileId: "editorlm-id", globalValue: true, applyToAllProfiles: [], migrateExisting: true,
      update: async () => { writes++; }, onConfigured: async () => { migrated = true; } };
    for (const globalValue of [true, false]) {
      assert.equal(await configureEditorLmCopilotDefault(storage, { ...settings, globalValue }), false);
      assert.equal(migrated, false);
      assert.equal(writes, 0);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
