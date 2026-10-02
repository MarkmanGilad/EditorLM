import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { applyCodexQueuePatch, codexQueuePatchFiles, codexQueuePatchVersion, planCodexPatchFile, type CodexPatchFile } from "../src/integrations/codexQueuePatch.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const fixture: CodexPatchFile = { relativePath: "test.js", before: "return undefined", after: "return { success: true }",
  originalSha256: hash("function release(){return undefined;}"), patchedSha256: hash("function release(){return { success: true };}") };

test("Codex workaround skips every other version before reading or writing", async () => {
  for (const version of ["26.928.40906", "26.930.21538", "26.1001.1", "26.930.21537-beta", ""])
    assert.equal(await applyCodexQueuePatch("/does-not-exist", version, "win32"), "skipped");
});
test("Codex workaround never applies unverified native platforms", async () => {
  for (const platform of ["darwin", "linux"] as const)
    assert.equal(await applyCodexQueuePatch("/does-not-exist", codexQueuePatchVersion, platform), "skipped");
});
test("verified transform is exact and idempotent", () => {
  const result = planCodexPatchFile(Buffer.from("function release(){return undefined;}"), fixture)!;
  assert.equal(result.toString(), "function release(){return { success: true };}");
  assert.equal(planCodexPatchFile(result, fixture), undefined);
});
test("unknown bytes and unexpected output are refused", () => {
  assert.throws(() => planCodexPatchFile(Buffer.from("user-modified"), fixture), /unknown_build/);
  assert.throws(() => planCodexPatchFile(Buffer.from("function release(){return undefined;}"), { ...fixture, patchedSha256: "bad" }), /output_mismatch/);
});
test("duplicate anchor cannot modify a bundle even with an allowed input hash", () => {
  const text = "return undefined;return undefined";
  assert.throws(() => planCodexPatchFile(Buffer.from(text), { ...fixture, originalSha256: hash(text) }), /anchor_mismatch/);
});
test("published allowlist contains both exact known Windows patches", () => {
  assert.equal(codexQueuePatchFiles.length, 2);
  assert.ok(codexQueuePatchFiles[0].after.includes("return{success:!0}"));
  assert.ok(codexQueuePatchFiles[1].after.includes("wasMessageAccepted(e,r.submissionOptions?.clientUserMessageId??r.id)"));
  for (const patch of codexQueuePatchFiles) {
    assert.match(patch.originalSha256, /^[a-f0-9]{64}$/);
    assert.match(patch.patchedSha256, /^[a-f0-9]{64}$/);
  }
});
test("same-version unverified bundle is left byte-for-byte intact and lock removed", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-codex-patch-"));
  try {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ publisher: "openai", name: "chatgpt", version: codexQueuePatchVersion }));
    await fs.mkdir(path.join(root, "out"));
    await fs.writeFile(path.join(root, "out/extension.js"), "unverified build");
    await assert.rejects(applyCodexQueuePatch(root, codexQueuePatchVersion, "win32"), /unknown_build/);
    assert.equal(await fs.readFile(path.join(root, "out/extension.js"), "utf8"), "unverified build");
    assert.deepEqual((await fs.readdir(root)).sort(), ["out", "package.json"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("registered version cannot override a different vendor manifest", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-codex-version-"));
  try {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ publisher: "openai", name: "chatgpt", version: "26.930.21538" }));
    assert.equal(await applyCodexQueuePatch(root, codexQueuePatchVersion, "win32"), "skipped");
    assert.deepEqual(await fs.readdir(root), ["package.json"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
