import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

type Action = { command: string; title: string; enablement?: string };
type Row = { when: string; command?: string; submenu?: string; group?: string };
type Manifest = { contributes: {
  commands: Action[]; menus: Record<string, Row[]>; keybindings: Row[];
  submenus: { id: string; label: string }[];
  views: { explorer: { id: string; name: string }[] };
} };
const manifest: Manifest = JSON.parse(readFileSync("package.json", "utf8"));
const { commands, menus, keybindings, views, submenus } = manifest.contributes;
const languages = ["Fr", "Es", "Ar", "He"];
const palette = [
  "desktopDiagnostics", "desktopUpdate", "showAgents", "manageCapabilities",
  "openWelcome", "gettingStarted", "myAccount", "signOut",
].map(name => "editorlm." + name);
const translated = commands.filter(({ command }) => command.endsWith("Fr")).map(({ command }) => command.slice(0, -2));
const aliases = translated.flatMap(id => (palette.includes(id) ? languages : languages.slice(0, 3)).map(suffix => id + suffix));

test("the static manifest is in sync and generated variants inherit the canonical restrictions", () => {
  const { syncManifest } = require(resolve("scripts/sync-command-languages.cjs"));
  const copy = structuredClone(manifest);
  assert.deepEqual(syncManifest(copy), manifest);
  const root = copy.contributes.menus["explorer/context"].find(row => row.command === "editorlm.reprocessSource")!;
  root.when = "extraRequirement && " + root.when;
  syncManifest(copy);
  for (const suffix of ["Fr", "Es", "Ar"]) {
    const row = copy.contributes.menus["explorer/context"].find(row => row.command === "editorlm.reprocessSource" + suffix);
    assert.ok(row?.when.includes("extraRequirement && isWorkspaceTrusted"));
  }
  const guard = copy.contributes.menus["explorer/context"].find(row => row.command === "editorlm.reprocessSource")!;
  guard.when = "isWorkspaceTrusted";
  assert.throws(() => syncManifest(copy), /expected a single locale condition/i);
});

test("aliases retain enablement, icons and category and never replace keyboard shortcuts or cloud actions", () => {
  const ids = commands.map(c => c.command);
  assert.equal(ids.length, new Set(ids).size);
  assert.equal(translated.length, 32);
  assert.equal(aliases.length, 104);
  for (const id of translated) {
    const original = commands.find(c => c.command === id)!;
    assert.doesNotMatch(id, /^editorlm\.(?:project\.|saveTranscript(?!Clip$)|playRecording|openMedia|editInOffice)/);
    for (const suffix of languages) {
      const command = id + suffix;
      const item = commands.find(c => c.command === command)!;
      assert.ok(item?.title && item.title !== original.title, command);
      assert.deepEqual(item, { ...original, command, title: item.title });
      if (suffix === "Ar" || suffix === "He") assert.match(item.title, /^\u202b[^\u202c]+\u202c$/);
      if (suffix === "Ar") assert.match(item.title, /\p{Script=Arabic}/u);
      if (suffix !== "He") assert.doesNotMatch(item.title, /\p{Script=Hebrew}/u);
      assert.equal(keybindings.some(key => key.command === command), false);
    }
  }
  const tagsName = views.explorer.find(view => view.id === "editorlm.tags")!.name;
  assert.equal(tagsName, "%editorlm.tags.viewName%");
  for (const lang of ["", ".en", ".fr", ".es", ".ar", ".he"]) {
    const names = JSON.parse(readFileSync("package.nls" + lang + ".json", "utf8"));
    assert.ok(names[tagsName.slice(1, -1)]);
    if (!lang || lang === ".en") assert.equal(names[tagsName.slice(1, -1)], "Tags");
  }
});

test("context menus and the palette retain each original guard and use English for unknown locales", () => {
  const locale = "editorlm.interfaceLocale";
  const desktop = "editorlm.desktopPilot";
  for (const id of [...translated, "editorlm.newOffice"]) {
    const key = id === "editorlm.newOffice" ? "submenu" : "command";
    for (const [slot, rows] of Object.entries(menus)) {
      if (slot.startsWith("editorlm.newOffice")) continue;
      const english = rows.filter(row => row[key] === id);
      if (slot === "commandPalette" && key === "command") assert.equal(english.length, 1, id);
      const match = (suffix: string) => rows.filter(row => row[key] === id + suffix);
      for (const suffix of languages) assert.equal(match(suffix).length, english.length, slot + " " + id + suffix);
      if (!english.length) continue;
      const row = english[0];
      if (id === "editorlm.openTranscriptText" && slot === "commandPalette") {
        assert.equal(row.when, "false");
        for (const suffix of languages) assert.deepEqual(match(suffix), [{ ...row, command: id + suffix }]);
        continue;
      }
      const common = palette.includes(id);
      const hebrew = match("He")[0];
      const onlyDesktop = common ? id.startsWith("editorlm.desktop") : hebrew.when.startsWith(desktop + " && ");
      const excluded = languages.slice(0, common ? 4 : 3).map(l => locale + " != " + l.toLowerCase()).join(" && ");
      const fallback = onlyDesktop ? excluded : "(!" + desktop + " || (" + excluded + "))";
      const canonical = common ? (onlyDesktop ? desktop + " && " : "") + fallback :
        hebrew.when.replace(locale + " == he", locale + " != he && " + fallback);
      assert.equal(row.when, canonical, slot + " " + id);
      for (const suffix of languages) {
        const filter = locale + " == " + suffix.toLowerCase();
        const when = common ? desktop + " && " + filter :
          (onlyDesktop || suffix === "He" ? "" : desktop + " && ") + hebrew.when.replace(locale + " == he", filter);
        assert.deepEqual(match(suffix)[0], { ...row, [key]: id + suffix, when });
      }
    }
  }
});

test("Office creates each document through the language of the enclosing submenu", () => {
  const labels = ["Nouveau document Office", "Nuevo documento de Office", "\u202bمستند Office جديد\u202c", "\u202bמסמך Office חדש\u202c"];
  for (const [i, suffix] of languages.entries()) {
    const id = "editorlm.newOffice" + suffix;
    assert.equal(submenus.find(menu => menu.id === id)?.label, labels[i]);
    assert.deepEqual(menus[id], menus["editorlm.newOffice"].map(row => ({ ...row, command: row.command + suffix })));
  }
});

test("only Desktop registers the expected aliases, forwarding every argument, result and error once", () => {
  const source = readFileSync(require.resolve("../src/ui/commandLanguages.js"), "utf8");
  const registered = new Map<string, (...args: unknown[]) => unknown>();
  const subscriptions: { dispose(): void }[] = [];
  const sent: unknown[][] = [];
  const result = Promise.resolve("ok");
  const error = new Error("canonical failure");
  const commands = {
    registerCommand(id: string, callback: (...args: unknown[]) => unknown) {
      assert.ok(!registered.has(id), id);
      registered.set(id, callback);
      return { dispose() { registered.delete(id); } };
    },
    executeCommand(...args: unknown[]) {
      if (args[1] === error) throw error;
      sent.push(args);
      return result;
    },
  };
  const api = {} as { registerLanguageCommands(context: { subscriptions: unknown[] }): void };
  const env: Record<string, string> = {};
  runInNewContext(source, { exports: api, process: { env }, require(id: string) {
    assert.equal(id, "vscode");
    return { commands };
  } });
  api.registerLanguageCommands({ subscriptions });
  assert.equal(registered.size, 0);
  env.EDITORLM_DESKTOP_SESSION_FILE = "synthetic";
  api.registerLanguageCommands({ subscriptions });
  assert.deepEqual([...registered.keys()].sort(), [...aliases].sort());
  const uri = { scheme: "file", path: "/work/ملف.docx" };
  const selection = [uri, { ...uri, path: "/work/טקסט.docx" }];
  for (const [id, run] of registered) {
    assert.equal(run(uri, selection, undefined), result);
    assert.equal(sent.length, 1);
    const args = sent.pop()!;
    assert.deepEqual(args, [id.slice(0, -2), uri, selection, undefined]);
    assert.equal(args[1], uri);
    assert.equal(args[2], selection);
    assert.throws(() => run(error), (e: unknown) => e === error);
  }
  for (const entry of subscriptions) entry.dispose();
  assert.equal(registered.size, 0);
});
