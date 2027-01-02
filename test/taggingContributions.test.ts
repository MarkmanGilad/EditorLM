import * as assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

test("tag controls are scoped to the single trusted Desktop workspace and language", () => {
  const { contributes: c } = JSON.parse(readFileSync("package.json", "utf8"));
  const views = c.views.explorer.filter((item: { id: string }) => item.id === "editorlm.tags");
  assert.equal(views.length, 1);
  assert.equal(views[0].type, "webview");
  assert.equal(views[0].visibility, "collapsed");
  const check = (when: string) => {
    assert.match(when, /isWorkspaceTrusted/);
    assert.match(when, /editorlm\.tagsReady/);
  };
  check(views[0].when);
  const commands: string[] = [];
  for (const command of c.commands) if (command.command.startsWith("editorlm.tags.")) {
    commands.push(command.command);
    check(command.enablement);
    assert.ok(command.title);
  }
  assert.equal(commands.length, new Set(commands).size);
  for (const cmd of ["show", "passage", "documents", "text", "open", "quick", "details", "undo", "redo", "preview", "back", "toggle"])
    for (const suffix of ["", "Fr", "Es", "Ar", "He"]) assert.ok(commands.includes("editorlm.tags." + cmd + suffix));
  for (const menu of Object.keys(c.menus)) for (const item of c.menus[menu]) {
    if (!item.command?.startsWith("editorlm.tags.")) continue;
    assert.ok(commands.includes(item.command));
    check(item.when);
    assert.equal(item.when.includes("editorlm.tagsAtCursor"), /^editorlm\.tags\.details(?:Fr|Es|Ar|He)?$/.test(item.command));
    const suffix = /(?:Fr|Es|Ar|He)$/.exec(item.command)?.[0];
    assert.ok(item.when.includes("editorlm.interfaceLocale " + (suffix ? "== " + suffix.toLowerCase() : "!= he")));
  }
  for (const item of c.keybindings) if (item.command.startsWith("editorlm.tags.")) {
    check(item.when);
    assert.match(item.when, /editorTextFocus && editorHasSelection/);
    assert.ok(item.key && item.mac);
  }
  for (const id of ["editorlm.project.export", "editorlm.project.exportHe"]) {
    const entry = c.commands.find((item: { command: string }) => item.command === id);
    assert.equal(entry.enablement, "editorlm.projectTransfer || editorlm.desktopProjectExport");
  }
  assert.equal(c.configurationDefaults["[editorlm-tag-text]"]["editor.wordWrap"], "on");
});
