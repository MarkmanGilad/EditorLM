import test from "node:test";
import assert from "node:assert/strict";
import { desktopMessages, desktopText, updateOffer } from "../src/ui/desktopMessages.js";
import { direction, locales } from "../src/ui/interfaceLocale.js";
import { installationFailureMessage, installationSteps } from "../src/shared/installationDiagnostics.js";

test("native actions keep variables and identifiers in five languages and restrict the unsigned warning to Windows", () => {
  for (const [name, row] of Object.entries(desktopMessages)) {
    assert.deepEqual(Object.keys(row).sort(), [...locales].sort(), name);
    const fields = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const locale of locales) {
      assert.ok(row[locale].trim(), name);
      assert.deepEqual(fields(row[locale]), fields(row.en), name);
    }
  }
  for (const locale of locales) {
    const status = {availableVersion: "1.42.3", sizeMB: 21.5, unsigned: true};
    const windows = updateOffer(locale, status, "win32");
    const apple = updateOffer(locale, {...status, installerReady: true}, "darwin");
    assert.ok(windows.title.includes(desktopText(locale, "unsigned")));
    assert.ok(!apple.title.includes(desktopText(locale, "unsigned")));
    assert.equal(windows.action, desktopText(locale, "download"));
    assert.equal(apple.action, desktopText(locale, "openInstaller"));
    assert.ok(apple.title.includes(direction(locale) === "rtl" ? "\u20681.42.3\u2069" : "1.42.3"));
    assert.ok(apple.title.includes((21.5).toLocaleString(locale)));
    for (const step of Object.keys(installationSteps) as (keyof typeof installationSteps)[]) {
      const failure = {at: "test", phase: "install", step, errorType: "Error", reason: "provider_pending",
        systemCode: "EPERM", syscall: "rename", location: "service.js:25:12"};
      const result = installationFailureMessage(failure, locale);
      assert.equal(result === installationFailureMessage(failure), locale === "en");
      for (const value of [failure.reason, failure.systemCode, failure.syscall, failure.location]) assert.ok(result.includes(value));
      assert.equal(installationFailureMessage(failure, "xx"), installationFailureMessage(failure));
    }
  }
});
