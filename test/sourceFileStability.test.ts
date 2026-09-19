import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { observeStableSource, SourceFileUnstableError } from "../src/sources/sourceFileStability.js";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
async function fixture(action: (root: string, file: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-stability-"));
  const file = path.join(root, "source.txt");
  try { await fs.writeFile(file, "before"); await action(root, file); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
}

test("unchanged samples and matching content are required before dispatch", async () => {
  await fixture(async root => {
    await observeStableSource(root, "source.txt", hash("before"), async () => {});
    await assert.rejects(observeStableSource(root, "source.txt", hash("other"), async () => {}), SourceFileUnstableError);
  });
});

test("partial saves between samples cannot pass even when the first hash would match", async () => {
  await fixture(async (root, file) => {
    await assert.rejects(observeStableSource(root, "source.txt", hash("before"), async () => { await fs.appendFile(file, "partial"); }), SourceFileUnstableError);
  });
});

test("same-size saves with restored mtime still require the expected content", async () => {
  await fixture(async (root, file) => {
    const before = await fs.stat(file);
    await assert.rejects(observeStableSource(root, "source.txt", hash("before"), async () => {
      await fs.writeFile(file, "edited");
      await fs.utimes(file, before.atime, before.mtime);
    }), SourceFileUnstableError);
  });
});

test("disappearance during sampling is a bounded-retry condition", async () => {
  await fixture(async (root, file) => {
    await assert.rejects(observeStableSource(root, "source.txt", hash("before"), async () => { await fs.unlink(file); }), SourceFileUnstableError);
  });
});
