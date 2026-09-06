import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("Open EditorLM changes the visible page and leaves native POST and retry intact", async () => {
  const script = await readFile("gateway/account-service/desktop-handoff.js", "utf8");
  for (const nextTitle of ["Continue setup in VS Code", "המשך בהתקנה בתוך VS Code"]) {
    const title = { textContent: "Continue in EditorLM" };
    const attributes: Record<string, string> = {};
    const message = { textContent: "Sign-in will finish there.", setAttribute: (key: string, value: string) => { attributes[key] = value; } };
    const button = { textContent: "Open EditorLM", disabled: false };
    let submit: (() => void) | undefined;
    const form = { dataset: { nextTitle, nextMessage: "Continue in the original window; retry if it did not open.", retryLabel: "Open EditorLM again" },
      querySelector: () => button, addEventListener: (event: string, callback: () => void) => { assert.equal(event, "submit"); submit = callback; } };
    const document = { title: "Original title", getElementById: () => form,
      querySelector: (selector: string) => selector === "main h1" ? title : message };
    // No network, location, window.close or credential APIs are supplied.
    runInNewContext(script, { document });
    assert.equal(title.textContent, "Continue in EditorLM");
    assert.ok(submit);
    submit(); // Form submit covers mouse, keyboard and accessibility activation.
    assert.equal(title.textContent, nextTitle);
    assert.equal(message.textContent, form.dataset.nextMessage);
    assert.equal(document.title, `${nextTitle} · EditorLM`);
    assert.equal(button.textContent, "Open EditorLM again");
    assert.equal(button.disabled, false);
    assert.equal(attributes["role"], "status");
    submit();
    assert.equal(button.disabled, false);
  }
  runInNewContext(script, { document: { getElementById: () => null } });
});
