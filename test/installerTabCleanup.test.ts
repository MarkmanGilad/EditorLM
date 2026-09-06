import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("both installer cleanup passes preserve an open setup page and a newly opened language page", async () => {
  // Execute the compiled production function with only the VS Code boundary
  // mocked. A signed-in account must not imply setup is complete.
  const extension = await readFile("out/src/extension.js", "utf8");
  const begin = extension.indexOf("async function closeInstallerTabs(");
  const end = extension.indexOf("async function openWelcomeIfNeeded(", begin);
  assert.ok(begin >= 0 && end > begin);
  class TextInput { constructor(public uri: { fsPath: string }) {} }
  const root = path.resolve("fixture-application-data");
  const setup = { label: "EditorLM Setup", isDirty: false, input: { viewType: "editorlm.welcome" } };
  const welcome = { label: "Welcome", isDirty: false, input: {} };
  const generated = { label: "WELCOME.md", isDirty: false, input: new TextInput({ fsPath: path.join(root, "EditorLM", "WELCOME.md") }) };
  const dirty = { ...generated, isDirty: true };
  const userFile = { label: "notes.md", isDirty: false, input: new TextInput({ fsPath: path.join(root, "notes.md") }) };
  let tabs = [setup, welcome, generated, dirty, userFile];
  const closed: unknown[] = [];
  const context = {
    path, usageConsent_js_1: { editorLmApplicationDataRoot: () => root },
    activeWelcomePanel: { dispose: () => { throw Error("Setup page was disposed"); } },
    microsoftWelcome_js_1: { isMicrosoftWelcomeTab: (tab: typeof setup) => tab === welcome },
    vscode: { TabInputText: TextInput, window: { tabGroups: {
      get all() { return [{ tabs }]; },
      close: async (selected: typeof tabs) => { closed.push(...selected); tabs = tabs.filter(tab => !selected.includes(tab)); },
    } } },
  };
  const cleanup: () => Promise<void> = runInNewContext(`${extension.slice(begin, end)}; closeInstallerTabs`, context);
  await cleanup();
  assert.deepEqual(closed, [welcome, generated]);
  const languagePage = { ...setup, input: { viewType: "editorlm.capabilities" } };
  tabs.push(languagePage); // User opens languages before the delayed second pass.
  await cleanup();
  assert.deepEqual(tabs, [setup, dirty, userFile, languagePage]);
  assert.deepEqual(closed, [welcome, generated]);
});
