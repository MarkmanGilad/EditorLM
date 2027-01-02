import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { languageLocales, ocrLanguageCodes, projectLanguage, projectNames, validateOcrLanguages } from "../src/core/languages.js";
import { buildProjectSettingsMarkdown, parseProjectSettingsMarkdown, updateProjectLanguageSettings } from "../src/core/projectSettings.js";
import { getInterfaceLocale, isLocale, locales, message, nativeNames, preferredLocale, plural, direction,
  setInterfaceLocale, websiteLocale, type MessageTable } from "../src/ui/interfaceLocale.js";
import { languageSelector, languageOptions } from "../src/ui/languageSelector.js";
import { azureOcrLocales } from "../src/gateway/ocrGatewayClient.js";
import { createPendingCapabilitySetup, readPendingCapabilitySetup } from "../src/capabilities/setupDraft.js";
import { approveUserSetup, readAccountLocale, readUserSetup, saveAccountLocale, userSetupKey } from "../src/capabilities/userSetup.js";

test("the standalone launcher, extension, project tools and OCR aliases agree", () => {
  const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const standalone = read("desktop/access/languages.js");
  assert.equal(standalone.slice(standalone.indexOf("\n") + 1), read("src/core/languageRuntime.js"));
  const browser: any = {};
  runInNewContext(standalone, browser);
  assert.deepEqual([...browser.EditorLmLanguages.locales], ["ar", "en", "es", "fr", "he"]);
  const py = read("resources/project-shell/tools/project_layout.py");
  const aliases = read("resources/project-shell/tools/azure_ocr.py");
  assert.deepEqual(Object.keys(ocrLanguageCodes).sort(), [...azureOcrLocales].sort());
  for (const [language, hint] of Object.entries(ocrLanguageCodes)) {
    assert.ok(aliases.includes(`'${hint}':'${language}'`));
    assert.deepEqual(validateOcrLanguages([hint]), [hint]);
  }
  for (const code of locales) {
    assert.ok(py.includes(`"${projectNames[code]}": "${code}"`));
    assert.equal(browser.EditorLmLanguages.direction(code), direction(code));
    assert.equal(browser.EditorLmLanguages.nativeNames[code], nativeNames[code]);
    assert.equal(projectLanguage(code), projectNames[code]);
    assert.equal(languageLocales[projectNames[code]], code);
    assert.equal(websiteLocale(code), code === "he" ? "he" : "en");
    const html = languageSelector(code);
    assert.equal(html.match(/<option /g)?.length, 5);
    assert.equal(html.match(/ selected/g)?.length, 1);
    assert.ok(html.includes(`lang="${code}" dir="${direction(code)}" selected>${nativeNames[code]}</option>`));
    assert.ok(languageOptions(code, "project").includes(`value="${projectNames[code]}"`));
  }
  assert.throws(() => languageSelector("en", 'x" autofocus="true'));
  assert.throws(() => validateOcrLanguages(["auto", "ara"]), /ocr_languages_invalid/);
});

test("only machine preferences use regional tags, legacy aliases and ordered fallback", () => {
  for (const [tags, result] of [
    [["de-DE", "fr-CA", "ar-SA"], "fr"], [["xx", "es_MX"], "es"], [["ar-EG", "en-GB"], "ar"],
    [["iw-IL"], "he"], [["en-IL", "he-IL"], "en"], [[null, "", {}, "bad_tag_###", "FR"], "fr"],
    [["zh-Hans", "en-US"], "en"], [["pt-BR"], "en"], [[], "en"],
  ] as const) assert.equal(preferredLocale(tags), result);
  for (const unknown of ["__proto__", "ar-EG", "iw", "toString", "he ", ""]) {
    assert.equal(isLocale(unknown), false);
    assert.throws(() => projectLanguage(unknown), /project_language_unsupported/);
  }
});

test("125 UI, conversation and writing combinations round-trip through setup and project settings", t => {
  const previous = getInterfaceLocale();
  t.after(() => setInterfaceLocale(previous));
  let pairs = 0;
  for (const locale of locales) for (const talk of locales) for (const write of locales) {
    const conversation = projectLanguage(talk), artifact = projectLanguage(write);
    const settings = { conversation, artifact, layoutVersion: 2 as const, ocrLanguages: ["auto"] };
    const document = buildProjectSettingsMarkdown(settings) + "\nKeep this note.\n";
    const draft = createPendingCapabilitySetup({ accountSubject: "test", locale, ids: ["editorlm.core"],
      hosts: [], conversation, artifact });
    setInterfaceLocale(locale);
    assert.deepEqual(readPendingCapabilitySetup(JSON.parse(JSON.stringify(draft)), "test"), draft);
    assert.equal(getInterfaceLocale(), locale);
    assert.deepEqual(parseProjectSettingsMarkdown(document), settings);
    assert.equal(updateProjectLanguageSettings(document, { conversation, artifact }), document);
    assert.ok(document.includes(`conversation_language: ${talk}\nartifact_language: ${write}\nocr_languages: auto`));
    assert.ok(document.includes(`response to the user in ${conversation}`));
    assert.ok(document.includes(`rewrite project artifacts in ${artifact}`));
    pairs++;
  }
  assert.equal(pairs, 125);
});

test("bad project choices remain errors and a display change cannot authorize an install", async () => {
  const settings = { conversation: "Spanish" as const, artifact: "Arabic" as const, layoutVersion: 2 as const, ocrLanguages: ["fra"] };
  const text = buildProjectSettingsMarkdown(settings);
  for (const bad of ["zz", "AR-EG", "ar\nartifact_language: en", "ar\nocr_languages: auto", ""]) {
    const badText = text.replace("artifact_language: ar", "artifact_language: " + bad);
    assert.throws(() => parseProjectSettingsMarkdown(badText));
    assert.throws(() => updateProjectLanguageSettings(badText, settings));
  }
  const data = new Map<string, unknown>();
  const store = {get: <T>(key: string) => data.get(key) as T | undefined,
    update: async (key: string, value: unknown) => {data.set(key, value);} };
  await approveUserSetup(store, { accountSubject: "A", locale: "en", ids: ["editorlm.core"],
    hosts: [], conversation: settings.conversation, artifact: settings.artifact }, [{id: "editorlm.core", version: "1.0.0"}]);
  const before = JSON.stringify(data.get(userSetupKey("A")));
  assert.equal(readAccountLocale(store, "A"), "en");
  await saveAccountLocale(store, "A", "fr");
  assert.equal(readAccountLocale(store, "A"), "fr");
  assert.equal(readAccountLocale(store, "B"), undefined);
  await saveAccountLocale(store, "B", "ar");
  assert.equal(readUserSetup(store.get(userSetupKey("B")), "B"), undefined);
  assert.equal(JSON.stringify(data.get(userSetupKey("A"))), before);
  assert.equal(readUserSetup({...JSON.parse(before), locale: "fr"}, "A")?.approval, undefined);
});

test("keyed messages keep named values literal and handle Arabic plural categories", t => {
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args));
  const table = { folder: {en: "Folder {name}", ar: "مجلد {name}", fr: "Dossier {name}",
    es: "Carpeta {incorrect}", he: "תיקייה {name}"} } satisfies MessageTable;
  assert.equal(message(table, "ar", "folder", {name: "$&{name}"}), "مجلد $&{name}");
  assert.equal(message(table, "es", "folder", {name: "fixture"}), "Folder fixture");
  assert.deepEqual(warnings, [["EditorLM missing translation", "folder"]]);
  assert.throws(() => message(table, "fr", "folder"));
  const counts = {zero: "zero", one: "one", two: "two", few: "few", many: "many", other: "other"};
  assert.deepEqual([0,1,2,3,11,100].map(n => plural(counts, "ar", n)), Object.keys(counts));
});
