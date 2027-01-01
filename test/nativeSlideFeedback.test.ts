import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as slides from "../src/sources/slideEvidenceLink.js";

// The built-in Markdown preview and PDF annotations use this compatibility command.
// Rich Markdown and Office already present failures from the slide command themselves.
function preview(locale: "en" | "he", execute: (command: string, raw: string) => Promise<unknown>) {
  const source = readFileSync("out/src/extension.js", "utf8");
  const start = source.indexOf('vscode.commands.registerCommand("editorlm.openPdfEvidenceLink",');
  const end = source.indexOf('vscode.commands.registerCommand("editorlm.openPdfAtPage",', start);
  assert.ok(start >= 0 && end > start);
  let open!: (raw: string) => Promise<unknown>;
  const messages: string[] = [];
  runInNewContext(source.slice(start, end).trim().replace(/,$/, ";"), {
    URL, Error, slideEvidenceLink_js_1: slides,
    interfaceLocale_js_1: { getInterfaceLocale: () => locale },
    localEvidence: { dispatch: (query: string) => execute("pdf", query) },
    vscode: {
      commands: {
        registerCommand: (name: string, callback: typeof open) => {
          assert.equal(name, "editorlm.openPdfEvidenceLink");
          open = callback;
        },
        executeCommand: execute,
      },
      window: { showErrorMessage: (message: string) => { messages.push(message); } },
    },
  });
  return { open, messages };
}

const slide = "editorlm://editorlm.editorlm/open-slide?slide=28";

for (const locale of ["he", "en"] as const) {
  test("Markdown reports one missing-slide error and preserves rejection in " + locale, async () => {
    const detail = locale === "he" ? "שקף 28 לא קיים. במצגת יש 27 שקפים." : "No slide 28. This presentation has 27 slides.";
    const missing = new Error(detail);
    let calls = 0;
    const { open, messages } = preview(locale, async (command, link) => {
      calls++;
      assert.equal(command, "editorlm.openSlideEvidenceLink");
      assert.equal(link, slide);
      throw missing;
    });
    await assert.rejects(open(slide), error => error === missing);
    assert.equal(calls, 1);
    assert.deepEqual(messages, [detail]);
  });

  test("Markdown must not display internal paths or untrusted slide error text in " + locale, async () => {
    for (const cause of [new Error("No slide 28. This presentation has 27 slides.\nC:\\Private\\file.pptx"),
      new Error("/Users/example/project/internal.txt"), "untrusted text", Object.create(null)]) {
      const { open, messages } = preview(locale, async () => { throw cause; });
      await assert.rejects(open(slide), error => error === cause);
      assert.deepEqual(messages, [locale === "he" ? "לא ניתן לפתוח את השקף. יש לבדוק את ההפניה." : "Could not open the slide. Check the reference."]);
    }
  });
}

test("the preview preserves valid slide results and PDF and media routing", async () => {
  const result = { status: "ok" };
  const calls: [string, string][] = [];
  const { open, messages } = preview("en", async (id, value) => { calls.push([id, value]); return result; });
  const start = slide.replace("28", "26");
  // A citation for 26–27 links to its first slide. Relative ranges are handled separately.
  assert.deepEqual(slides.parseSlideFragment("slide=26-27"), { slide: 26, end: 27 });
  assert.equal(await open(start), result);
  const pdf = "editorlm://editorlm.editorlm/open-pdf?page=2";
  const media = "editorlm://editorlm.editorlm/open-media?start=100";
  assert.equal(await open(pdf), result);
  assert.equal(await open(media), result);
  assert.deepEqual(calls, [["editorlm.openSlideEvidenceLink", start], ["pdf", "?page=2"], ["editorlm.openMediaRangeLink", media]]);
  assert.deepEqual(messages, []);
});

test("ordinary PDF and media errors preserve their own handling", async () => {
  const failure = new Error("existing handler");
  const { open, messages } = preview("he", async () => { throw failure; });
  for (const path of ["open-pdf", "open-media"]) {
    await assert.rejects(open("editorlm://editorlm.editorlm/" + path + "?page=2"), error => error === failure);
  }
  assert.deepEqual(messages, []);
});
