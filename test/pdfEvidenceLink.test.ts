import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { buildPdfPageLink, parsePdfEvidenceQuery } from "../src/integrations/pdfPageNavigation.js";
import { resolvePdfEvidenceLink } from "../src/sources/pdfEvidenceLink.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";

async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-pdf-link-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-pdf-link-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "sources"));
  await fs.mkdir(path.join(root, ".editorlm/state"), { recursive: true });
  await fs.writeFile(path.join(root, "AGENTS.md"), "Fixture\n");
  await fs.writeFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "Fixture\n");
  await writeProjectSettings(root, { layoutVersion: 2, conversation: "English", artifact: "English" });
  const source = "sources/דו״ח #1.pdf";
  await fs.writeFile(path.join(root, source), "PDF link fixture; no PDF parsing.");
  await processBasicTextSource(root, source);
  const record = (await readSourceRegistry(root)).sources[source]!;
  const identity = { sourceId: record.sourceId, versionId: record.currentVersion };
  const query = new URL(buildPdfPageLink(source, 7, identity)).search;
  return { root, source, identity, query };
}

test("evidence links follow an unchanged renamed identity, ignoring another file at the path hint", async t => {
  const { root, source, query, identity } = await fixture(t);
  const moved = "sources/renamed.pdf";
  await fs.rename(path.join(root, source), path.join(root, moved));
  await processExistingBasicTextSources(root);
  await fs.writeFile(path.join(root, source), "Different original at the old path.");
  await processBasicTextSource(root, source);
  const resolved = await resolvePdfEvidenceLink(root, query);
  assert.equal(resolved.status, "current");
  if (resolved.status !== "current") throw new Error("Expected current identity");
  assert.equal(resolved.target.relativePath, moved);
  assert.equal(resolved.target.page, 7);
  assert.notEqual((await readSourceRegistry(root)).sources[source]!.sourceId, identity.sourceId);
  const withoutHint = new URLSearchParams(query); withoutHint.delete("path");
  assert.deepEqual(await resolvePdfEvidenceLink(root, withoutHint.toString()), resolved);
});

test("deleted or unknown identity never opens a replacement or a path fallback", async t => {
  const { root, source, query } = await fixture(t);
  await fs.unlink(path.join(root, source));
  await processExistingBasicTextSources(root);
  await assert.rejects(resolvePdfEvidenceLink(root, query), /was deleted/);
  const unknown = new URLSearchParams(query); unknown.set("sourceId", "source-unknown");
  await fs.writeFile(path.join(root, source), "Replacement awaiting identity decision");
  await assert.rejects(resolvePdfEvidenceLink(root, unknown.toString()), /not registered/);
  await processExistingBasicTextSources(root);
  await assert.rejects(resolvePdfEvidenceLink(root, query), /unresolved identity/);
});

test("changed content and canonical revisions do not silently reuse an old citation page", async t => {
  const { root, source, query } = await fixture(t);
  const revision = new URLSearchParams(query); revision.set("canonicalRevision", "1");
  const staleText = await resolvePdfEvidenceLink(root, revision.toString());
  assert.equal(staleText.status, "version_changed");
  await fs.writeFile(path.join(root, source), "New PDF content");
  await assert.rejects(resolvePdfEvidenceLink(root, query), /changed since registration/);
  await processBasicTextSource(root, source);
  const stale = await resolvePdfEvidenceLink(root, query);
  assert.equal(stale.status, "version_changed");
  if (stale.status !== "version_changed") throw new Error("Expected changed version");
  assert.equal(stale.currentTarget.page, 1);
  const future = new URLSearchParams(query); future.set("versionId", "v99");
  await assert.rejects(resolvePdfEvidenceLink(root, future.toString()), /version.*not registered/);
});

test("path-only evidence is explicitly unverified without allocating identities or rewriting files", async t => {
  const { root, source } = await fixture(t);
  const registryPath = path.join(root, ".editorlm/state/source-registry.json");
  const before = await fs.readFile(registryPath);
  const result = await resolvePdfEvidenceLink(root, new URL(buildPdfPageLink(source, 2)).search);
  assert.equal(result.status, "path_only");
  assert.deepEqual(await fs.readFile(registryPath), before);
});

test("evidence query decoding rejects malformed, duplicated, incomplete and escaping targets", () => {
  const root = path.resolve("project");
  for (const query of [
    "sourceId=a&versionId=v1&page=1&page=2", "sourceId=a&page=1", "versionId=v1&page=1",
    "sourceId=a&versionId=v0&page=1", "sourceId=a&versionId=v1&page=1&canonicalRevision=-1",
    "sourceId=a&versionId=v1&page=1&path=../secret.pdf", "path=sources/a.pdf&page=1&unknown=1",
    "path=sources/%FF.pdf&page=1", "path=sources/%xx.pdf&page=1", "path=C:%5Csecret.pdf&page=1",
    "sourceId=%00&versionId=v1&page=1", "path=sources/a.pdf&page=1e2",
  ]) assert.throws(() => parsePdfEvidenceQuery(root, query), Error, query);
});
