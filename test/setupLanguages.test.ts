import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locales } from "../src/core/languages.js";
import { agentHostIds } from "../src/core/agentHosts.js";
import { buildProjectSettingsMarkdown, projectSettingsRelativePath } from "../src/core/projectSettings.js";
import { loadCapabilitySetupModel } from "../src/capabilities/setupDefaults.js";
import { capabilityMessage, hostConsentText } from "../src/ui/capabilityMessages.js";
import { setupMessages, setupText, setupApprovalHtml } from "../src/ui/setupMessages.js";
import { setupErrors } from "../src/ui/setupErrors.js";

test("setup instructions and common errors have complete matching fields in all five languages", () => {
  const slots = (text: string) => (text.match(/\{[^}]+\}/g) ?? []).sort();
  for (const [key, row] of Object.entries({ ...setupMessages, ...setupErrors })) {
    assert.deepEqual(Object.keys(row).sort(), [...locales].sort(), key);
    for (const locale of locales) {
      assert.ok(row[locale].trim(), key + "." + locale);
      assert.deepEqual(slots(row[locale]), slots(row.en), key + "." + locale);
      if (locale !== "he") assert.doesNotMatch(row[locale], /[\u0590-\u05ff]/u, key + "." + locale);
    }
  }
});

test("translated diagnostics retain safe error codes, avoid leaking raw exceptions and do not mistake a local check for sign-in", () => {
  for (const locale of locales) {
    for (const [code, row] of Object.entries(setupErrors)) {
      assert.equal(capabilityMessage(Error(code), locale), row[locale]);
      assert.equal(capabilityMessage(code, "unsupported"), row.en);
    }
    for (const code of ["constructor", "__proto__", "token-123", "setup_check:private-path:timeout"]) {
      assert.equal(capabilityMessage(Error(code), locale), setupErrors.capability_installation_failed[locale]);
    }
    assert.equal(capabilityMessage("unauthenticated", locale), setupErrors.capability_account_unavailable[locale]);
    assert.equal(capabilityMessage("rate_limited\nrate_limited", locale), setupErrors.skill_rate_limited[locale]);
    const check = capabilityMessage("setup_check:codex:timeout", locale);
    assert.match(check, /Codex: The local MCP check did not respond within 15 seconds/);
    if (locale !== "he" && locale !== "en") assert.ok(check.startsWith(setupErrors.capability_setup_check_failed[locale]));
  }
});

test("new languages introduce the complete approved English notice for exactly the selected assistants", () => {
  for (const locale of ["fr", "es", "ar"]) {
    const intro = setupText(locale, "approvalInEnglish");
    assert.ok(intro && setupApprovalHtml(locale).startsWith(intro));
    assert.ok(setupApprovalHtml(locale).includes('<span dir="ltr" lang="en">' + setupApprovalHtml("en") + "</span>"));
    for (let mask = 0; mask < 1 << agentHostIds.length; mask++) {
      const hosts = agentHostIds.filter((_, i) => mask & (1 << i));
      const approved = hostConsentText(hosts, "en");
      const expected = approved.split("\n\n").map(paragraph => "\u2066" + paragraph + "\u2069").join("\n\n");
      assert.equal(hostConsentText(hosts, locale), approved ? intro + "\n" + expected : "");
    }
  }
});

test("invalid saved language fields stop setup before a catalog request and leave every byte intact", async () => {
  const project = await mkdtemp(join(tmpdir(), "editorlm-setup-languages-"));
  try {
    await mkdir(join(project, ".editorlm"));
    const file = join(project, projectSettingsRelativePath);
    const base = buildProjectSettingsMarkdown({ conversation: "Arabic", artifact: "French", ocrLanguages: ["auto"], layoutVersion: 2 });
    let calls = 0;
    for (const [field, invalid, expected] of [
      ["conversation_language: ar", "conversation_language: ar-EG", "project_language_unsupported"],
      ["artifact_language: fr", "artifact_language: zz", "project_language_unsupported"],
      ["artifact_language: fr", "artifact_language: fr\nartifact_language: es", "project_settings_invalid"],
      ["ocr_languages: auto", "ocr_languages: auto,spa", "ocr_languages_invalid"],
    ]) {
      const original = base.replace(field, invalid);
      assert.notEqual(original, base);
      await writeFile(file, original);
      await assert.rejects(loadCapabilitySetupModel(project, "owner", async () => { calls++; return []; }),
        (error: Error) => error.message === expected);
      assert.equal(await readFile(file, "utf8"), original);
      for (const locale of locales) assert.match(capabilityMessage(expected, locale), /PROJECT_SETTINGS\.md/);
    }
    assert.equal(calls, 0);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
