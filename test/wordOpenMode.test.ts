import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("Word finalization defaults to viewing, honors no-open, and rejects unknown modes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-word-modes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "work"));
  await writeFile(join(root, "work/input.delivery.md"), "# Delivery\nReadable content.\n");
  const service = new ManagedToolService(root, async () => {});
  const calls: Array<{ script: string; args: string[] }> = [];
  // Capture the subprocess boundary without opening the user's Word application.
  Object.assign(service, { run: async (script: string, args: string[]) => {
    calls.push({ script, args }); return { stdout: "work/result.docx" };
  } });
  await service.finalizeWord("work/input.delivery.md");
  await service.finalizeWord("work/input.delivery.md", undefined, undefined, "none");
  await service.finalizeWord("work/input.delivery.md", undefined, undefined, "word");
  assert.deepEqual(calls.map(call => call.args[call.args.indexOf("--open-in") + 1]), [process.platform === "linux" ? "none" : "word", "none", "word"]);
  assert.ok(calls.every(call => call.script === "finalize-word.py"));
  for (const value of [null, "vscode", "invalid", false]) {
    await assert.rejects(service.finalizeWord("work/input.delivery.md", undefined, undefined, value),
      (error: unknown) => (error as { code: string }).code === "invalid_open_in");
  }
  assert.equal(calls.length, 3);
  await service.finalizeWord("work/existing.docx", undefined, undefined, undefined, true);
  assert.equal(calls.pop()!.args.at(-2), "none");
  await service.finalizeWord("work/existing.docx", undefined, undefined, "none", true);
  assert.ok(calls[3].args.includes("--render-only"));
  await service.finalizeWord("work/existing.docx", undefined, "sources/templates/chosen.docx", "none", true);
  assert.ok(calls[4].args.includes("--template"));
  await assert.rejects(service.finalizeWord("work/existing.docx", "work/new.docx", undefined, "none", true));
  await service.finalizeWord("sources/templates/plain.docx", "work/copy.docx", undefined, "none", false, true);
  assert.deepEqual(calls[5].args, ["--prepare-template", "--source", "sources/templates/plain.docx", "--output", "work/copy.docx", "--open-in", "none"]);
  await assert.rejects(service.finalizeWord("sources/templates/plain.docx", undefined, undefined, "none", false, true));
  await assert.rejects(service.finalizeWord("sources/templates/plain.docx", "sources/copy.docx", undefined, "none", false, true));
  await assert.rejects(service.finalizeWord("sources/templates/plain.docx", "work/copy.docx", undefined, "none", true, true));
  await assert.rejects(service.finalizeWord("sources/templates/plain.docx", "work/copy.docx", undefined, "none", false, "true"));

});


test("Hebrew delivery inputs keep their document name for Word and HTML and retain validation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-word-hebrew-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "work"));
  await writeProjectSettings(root, { artifact: "Hebrew", conversation: "English", layoutVersion: 2 });
  const source = "work/טיעון לוועדה.להפקה.md";
  await writeFile(join(root, source), "# מסמך\nתוכן מאומת.\n");
  const service = new ManagedToolService(root, async () => {});
  const calls: Array<{ script: string; args: string[] }> = [];
  Object.assign(service, { run: async (script: string, args: string[]) => { calls.push({ script, args }); return {}; } });
  await service.finalizeWord(source, undefined, undefined, "none");
  assert.equal(calls[0].args[calls[0].args.indexOf("--output") + 1], "work/טיעון לוועדה.docx");
  await service.finalizeDocument(source, "work/טיעון לוועדה.html", "html");
  assert.equal(calls[1].args[calls[1].args.indexOf("--source") + 1], source);
  await assert.rejects(service.finalizeWord("work/טיעון לוועדה.md"));
  await writeFile(join(root, source), '<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{}} -->\n');
  await assert.rejects(service.finalizeWord(source), (error: unknown) => (error as { code: string }).code === "invalid_delivery_input");
  assert.equal(calls.length, 2);
});
