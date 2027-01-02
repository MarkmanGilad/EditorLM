import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { saveAccountLocale, userSetupKey } from "../src/capabilities/userSetup.js";
import { entryLocale, getInterfaceLocale, initialInterfaceLocaleKey, interfaceLocaleKey, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import { windowLocale } from "../src/ui/windowLocale.js";

function memory() {
  const values = new Map<string, unknown>();
  const writes: string[] = [];
  return { values, writes, get<T>(key: string) {return values.get(key) as T | undefined;},
    async update(key: string, value: unknown) { values.set(key, value); writes.push(key); } };
}

test("only an explicit launcher choice overrides English on Hebrew, Arabic and other systems", () => {
  const saved = process.env.EDITORLM_DESKTOP_LOCALE;
  const original = process.env.LANG;
  try {
    for (const system of ["he_IL", "ar_EG", "es_MX", "fr_CA"]) {
      process.env.LANG = system;
      delete process.env.EDITORLM_DESKTOP_LOCALE;
      assert.equal(entryLocale(), "en");
      process.env.EDITORLM_DESKTOP_LOCALE = "invalid";
      assert.equal(entryLocale(), "en");
      for (const manual of ["en", "fr", "es", "ar", "he"]) {
        process.env.EDITORLM_DESKTOP_LOCALE = manual;
        assert.equal(entryLocale(), manual);
      }
    }
  } finally {
    if (original === undefined) delete process.env.LANG;
    else process.env.LANG = original;
    if (saved === undefined) delete process.env.EDITORLM_DESKTOP_LOCALE;
    else process.env.EDITORLM_DESKTOP_LOCALE = saved;
  }
});

test("opening an existing project preserves its prior fallback and reads no other window's preferences", async () => {
  const folder = await mkdtemp(join(tmpdir(), "language-window-"));
  const workspaceState = memory(), globalState = memory();
  try {
    await saveAccountLocale(globalState, "one", "he");
    globalState.writes.length = 0;
    const stores = {workspaceState, globalState};
    const open = () => windowLocale(stores, folder, "es", true, () => "one");
    await open();
    assert.equal(getInterfaceLocale(), "he", "a new folder can use the current account");
    await mkdir(join(folder, ".editorlm"));
    const file = join(folder, ".editorlm", "PROJECT_SETTINGS.md");
    const original = "conversation_language: fr\nartifact_language: es\nocr_languages: ara\n";
    await writeFile(file, original);
    await open();
    assert.equal(getInterfaceLocale(), "en");
    workspaceState.values.set(initialInterfaceLocaleKey, "fr");
    const session = await open();
    assert.equal(getInterfaceLocale(), "fr");
    assert.deepEqual(workspaceState.writes, []);
    await session.choose("ar");
    await open();
    assert.equal(getInterfaceLocale(), "ar");
    assert.deepEqual(workspaceState.writes, [interfaceLocaleKey]);
    assert.deepEqual(globalState.writes, []);
    assert.equal(await readFile(file,"utf8"), original);
  } finally {
    setInterfaceLocale("en");
    await rm(folder, {recursive:true,force:true});
  }
});

test("unidentified windows never share a personal default and explicit choices cannot approve setup", async () => {
  const workspaceState = memory(), globalState = memory();
  globalState.values.set(interfaceLocaleKey, "he");
  let identity: string | undefined;
  const display = await windowLocale({workspaceState,globalState}, undefined, "es", true, () => identity);
  try {
    assert.equal(getInterfaceLocale(), "es");
    await display.choose("ar");
    assert.deepEqual(globalState.writes, []);
    identity = "first";
    display.accountChanged();
    assert.equal(getInterfaceLocale(), "ar", "first sign-in retains a local choice without writing it to the new account");
    display.restore();
    assert.equal(getInterfaceLocale(), "ar");
    assert.deepEqual(globalState.writes, []);
    await display.choose("fr");
    identity = "second";
    display.accountChanged();
    assert.equal(getInterfaceLocale(), "es");
    await display.choose("he");
    identity = undefined;
    display.accountChanged();
    assert.equal(getInterfaceLocale(), "es");
    identity = "first";
    display.accountChanged();
    assert.equal(getInterfaceLocale(), "fr");
    assert.deepEqual(globalState.writes, [userSetupKey("first") + ".display",userSetupKey("second") + ".display"]);
    assert.deepEqual(workspaceState.writes, []);
    identity = undefined;
    const fresh = await windowLocale({workspaceState,globalState}, undefined, "es", true, () => identity);
    await fresh.choose("he");
    identity = "first";
    fresh.accountChanged();
    assert.equal(getInterfaceLocale(), "fr", "the saved account preference wins");
    identity = "third";
    fresh.accountChanged();
    assert.equal(getInterfaceLocale(), "es", "temporary choice cannot follow a user switch");
    await windowLocale({workspaceState,globalState}, undefined, "es", false, () => assert.fail("no desktop identity lookup"));
    assert.equal(getInterfaceLocale(), "en");
  } finally { setInterfaceLocale("en"); }
});
