import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { restartProcessor } from "../src/sources/sourceReprocessing.js";
import { setInterfaceLocale } from "../src/ui/interfaceLocale.js";

test("restart menus select one supported evidence document in the active language", async () => {
  const { contributes } = JSON.parse(await readFile("package.json", "utf8"));
  for (const suffix of ["", "He"]) {
    const id = "editorlm.reprocessSource" + suffix;
    assert.equal(contributes.commands.find((c: any) => c.command === id).enablement, "isWorkspaceTrusted");
    for (const menu of ["explorer/context", "commandPalette"]) {
      const entry = contributes.menus[menu].find((m: any) => m.command === id);
      assert.match(entry.when, /isWorkspaceTrusted/);
      assert.ok(entry.when.includes("editorlm.interfaceLocale " + (suffix ? "==" : "!=") + " he"));
      if (menu !== "explorer/context") continue;
      assert.match(entry.when, /!explorerResourceIsFolder/);
      const pattern = new RegExp(entry.when.split("resourcePath =~ /")[1].split("/i &&")[0], "i");
      for (const name of ["sources/a.PDF", "sources/sub/אבגד.docx", "sources/sub/template.rtf", "sources/x.png"]) {
        assert.ok(pattern.test("/project/" + name));
        assert.ok(restartProcessor(name));
      }
      for (const name of ["work/x.pdf", "sources/templates/a.docx", "sources/examples/b.pdf",
        "sources/starter/a.rtf", "sources/b.mp3", "sources/b.md", "sources/b.doc", "sources/b.msg"])
        assert.equal(pattern.test("/project/" + name), false);
    }
  }
});

test("Explorer restart confirms once, honours cancel and trust changes and never dispatches multiple files", async () => {
  const root = path.resolve("fixture"), source = "sources/דוגמה.pdf";
  const uri = { scheme: "file", fsPath: path.join(root, source) };
  let ready = true, trusted: string | undefined = root, confirm = false, loseTrust = false, palette = false;
  let locale = "he", switchDuringPrompt = false;
  const processed = { sourceSha256: "source", lastProcessed: { canonicalTextSha256: "text", locationMapSha256: "map", sourceSha256: "source" } };
  const registry = {
    sources: { [source]: processed, "sources/active.pdf": { ...processed, extractionRequest: {} },
      "sources/templates/excluded.docx": processed, "sources/unprocessed.pdf": {}, "sources/original.md": processed,
      "sources/changed.pdf": { ...processed, sourceSha256: "changed" } },
    unresolvedIdentities: {},
  };
  const calls: string[] = [], dialogs: string[] = [], errors: string[] = [];
  const commands = new Map<string, (file?: typeof uri, selected?: typeof uri[]) => Promise<void>>();
  const vscode = {
    window: {
      showQuickPick: (names: string[], options: { canPickMany: boolean }) => {
        assert.ok(palette, "Explorer already supplied the path");
        assert.deepEqual(Array.from(names), [source]);
        assert.equal(options.canPickMany, false);
        return source;
      },
      showErrorMessage: (message: string) => errors.push(message),
      showInformationMessage: () => {},
      showWarningMessage: (_: string, options: { modal: boolean; detail: string }, action: string) => {
        assert.equal(options.modal, true);
        dialogs.push(options.detail);
        if (switchDuringPrompt) {
          setInterfaceLocale("fr");
          setInterfaceLocale(locale);
        }
        if (loseTrust) trusted = undefined;
        return confirm ? action : undefined;
      },
    },
    commands: { registerCommand: (id: string, handler: any) => { commands.set(id, handler); } },
  };
  const filename = path.resolve("out/src/ui/reprocessDocument.js");
  const local = createRequire(filename), moduleExports: any = {};
  runInNewContext(await readFile(filename, "utf8"), {
    exports: moduleExports, require: (id: string) => id === "vscode" ? vscode
      : id.endsWith("/sourceRegistry.js") ? { readSourceRegistry: async () => registry }
      : id.endsWith("/projectLayout.js") ? { ...local(id), readProjectLayoutVersion: async () => 2 }
      : id.endsWith("/sourceReprocessing.js")
      ? { restartProcessor, prepareSourceRestart: async (folder: string, name: string) => {
        assert.equal(folder, root); assert.equal(name, source); return { processor: "ocr", fingerprint: "confirmed" };
      } } : local(id),
  });
  moduleExports.registerDocumentRestart({ subscriptions: [] }, {
    locale: () => locale, trustedRoot: () => trusted, isReady: async () => ready,
    submit: async (folder: string, name: string, fingerprint: string) => {
      assert.equal(folder, root); assert.equal(fingerprint, "confirmed"); calls.push(name); return { status: "queued" };
    },
  });
  const activate = commands.get("editorlm.reprocessSourceHe")!;
  await activate(uri, [uri, uri]);
  assert.equal(dialogs.length, 0);
  await activate(uri);
  assert.equal(dialogs.length, 1);
  assert.ok(dialogs[0]!.includes(source));
  assert.match(dialogs[0]!, /תיקונים.*OCR.*הטמעות/);
  assert.equal(calls.length, 0);
  confirm = true;
  loseTrust = true;
  await activate(uri);
  assert.equal(calls.length, 0);
  trusted = root; loseTrust = false; ready = false;
  await activate(uri);
  assert.equal(calls.length, 0);
  ready = true;
  await activate(uri);
  assert.deepEqual(calls, [source]);
  palette = true;
  await activate();
  assert.deepEqual(calls, [source, source]);
  try {
    locale = "ar";
    setInterfaceLocale(locale);
    switchDuringPrompt = true;
    await activate(uri);
    assert.equal(calls.length, 2, "a replaced confirmation must not restart processing, even after switching back");
    assert.match(dialogs.at(-1)!, /الإنجليزية[\s\S]*Previous edits and reviews[\s\S]*OCR and embeddings/);
  } finally { setInterfaceLocale("en"); }
  assert.deepEqual(errors, []);
});
