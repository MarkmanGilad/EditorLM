import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { runInNewContext } from "node:vm";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
const { guardSettingsWrite, preparePrint } = createRequire(__filename)(resolve("installer/prepare-print.cjs"));

test("Print startup skips the unregistered destination of its namespace object", async () => {
  // The current Print namespace is returned even when a profile has no saved settings.
  const original = 'async function run(){for(const [s,r] of Object.entries(c)){const a=e.get(s);void 0===a?l.logger.debug(`Settings migration: ${s} was not set`):await e.update(r,a)}};run()';
  const writes: unknown[] = [];
  const context = { c: { "print.alternateBrowser": "print.browser.useAlternate", "print.folder.fileNames": "print.folder.fileNames" },
    e: { get: (key: string) => key === "print.alternateBrowser" ? { path: "", enable: false } : true,
      inspect: (key: string) => key === "print.folder.fileNames" ? { defaultValue: true } : { key },
      update: async (key: string, value: unknown) => { if (key === "print.browser.useAlternate") throw Error("unregistered"); writes.push([key, value]); } },
    l: { logger: { debug() {} } } };
  await assert.rejects(runInNewContext(original, context), /unregistered/);
  await runInNewContext(guardSettingsWrite(original), context);
  assert.deepEqual(writes, [["print.folder.fileNames", true]]);
});

test("Print preparation refuses modified code and unrelated extensions without writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-"));
  try {
    await mkdir(join(root, "dist"));
    const target = join(root, "dist/extension.js");
    await writeFile(target, "user changes");
    await writeFile(join(root, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0", main: "./dist/extension.js" }));
    assert.throws(() => preparePrint(root), /integrity_mismatch/);
    await writeFile(join(root, "package.json"), JSON.stringify({ publisher: "other", name: "vscode-print" }));
    assert.throws(() => preparePrint(root), /identity_mismatch/);
    assert.equal(await readFile(target, "utf8"), "user changes");
  } finally { await rm(root, { recursive: true, force: true }); }
});
