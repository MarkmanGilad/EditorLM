import assert from "node:assert/strict";
import test from "node:test";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("Word finalization defaults to viewing, honors no-open, and rejects unknown modes", async () => {
  const service = new ManagedToolService(process.cwd(), async () => {});
  const calls: Array<{ script: string; args: string[] }> = [];
  // Capture the subprocess boundary without opening the user's Word application.
  Object.assign(service, { run: async (script: string, args: string[]) => {
    calls.push({ script, args }); return { stdout: "work/result.docx" };
  } });
  await service.finalizeWord("work/input.md");
  await service.finalizeWord("work/input.md", undefined, undefined, "none");
  await service.finalizeWord("work/input.md", undefined, undefined, "word");
  assert.deepEqual(calls.map(call => call.args[call.args.indexOf("--open-in") + 1]), ["word", "none", "word"]);
  assert.ok(calls.every(call => call.script === "finalize-word.py"));
  for (const value of [null, "vscode", "invalid", false]) {
    await assert.rejects(service.finalizeWord("work/input.md", undefined, undefined, value),
      (error: unknown) => (error as { code: string }).code === "invalid_open_in");
  }
  assert.equal(calls.length, 3);
  await service.finalizeWord("work/existing.docx", undefined, undefined, "none", true);
  assert.ok(calls[3].args.includes("--render-only"));
  await assert.rejects(service.finalizeWord("work/existing.docx", "work/new.docx", undefined, "none", true));
});
