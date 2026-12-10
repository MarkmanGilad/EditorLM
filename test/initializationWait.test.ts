import test from "node:test";
import assert from "node:assert/strict";
import { initializationWaitHtml } from "../src/ui/initializationWait.js";

test("new project waiting page asks the user to wait before working in both languages", () => {
  for (const [locale, message] of [["he", "יש להמתין לסיום ההכנה"], ["en", "Please wait until setup is complete"]]) {
    const html = initializationWaitHtml(locale);
    assert.match(html, new RegExp(message));
    assert.match(html, /role="status"/);
    assert.doesNotMatch(html, /<button|<form|<script/);
  }
});
