import assert from "node:assert/strict";
import test from "node:test";
import { chunkApprovedScope, checkedEmbeddingSourceScopes } from "../src/embedding/scopedChunks.js";
import { chunkSource } from "../src/embedding/chunker.js";
import type { EmbeddableSource } from "../src/embedding/models.js";

function fixture(): EmbeddableSource {
  return { relativePath: "sources/local.pdf", format: "pdf", canonicalTextPath: ".editorlm/processed/local.txt",
    text: "First secret\n\nApproved alpha\nApproved detail\n\nSecond secret\n\nApproved omega",
    sourceFingerprint: "f".repeat(64), modifiedAtMs: 0, sizeBytes: 0,
    sourceRevision: { sourceId: "source-local", versionId: "v2", sourceSha256: "a".repeat(64), canonicalRevision: 3 },
    locations: [ [1, 1, 1], [2, 3, 4], [3, 6, 6], [4, 8, 8] ].map(([page, start, end]) => ({
      sourceLocation: `page[${page}]`, pageNumber: page, parsedTextLineStart: start!, parsedTextLineEnd: end!,
    })) };
}

test("public scopes require exact source membership and never default a missing entry to full source", () => {
  const sources = ["sources/a.pdf", "sources/b.pdf"];
  const scope = { kind: "source_locations", versionId: "v2", locations: ["page[2]"] };
  const valid = { [sources[0]!]: scope, [sources[1]!]: { kind: "whole_source" } };
  assert.deepEqual(checkedEmbeddingSourceScopes(valid, sources), valid);
  assert.equal(checkedEmbeddingSourceScopes(undefined, sources), undefined);
  for (const value of [null, [], {}, { [sources[0]!]: scope }, { ...valid, "sources/c.pdf": scope },
    { ...valid, [sources[0]!]: { ...scope, locations: [] } }, { ...valid, [sources[0]!]: { ...scope, extra: true } }]) {
    assert.throws(() => checkedEmbeddingSourceScopes(value, sources));
  }
  assert.throws(() => checkedEmbeddingSourceScopes(valid));
  assert.throws(() => checkedEmbeddingSourceScopes(valid, [sources[0]!, sources[0]!]));
});

test("limited scope excludes neighbours and preserves absolute locations across separated ranges", () => {
  const source = fixture();
  const chunks = chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[4]", "page[2]"] });
  assert.deepEqual(chunks.map(chunk => [chunk.lineStart, chunk.lineEnd]), [[3, 4], [8, 8]]);
  assert.deepEqual(chunks.map(chunk => chunk.pages), [[2], [4]]);
  assert.deepEqual(chunks.map(chunk => chunk.pageSpans), [[{ pageNumber: 2, lineStart: 3, lineEnd: 4 }], [{ pageNumber: 4, lineStart: 8, lineEnd: 8 }]]);
  assert.equal(chunks.some(chunk => /secret/.test(chunk.text)), false);
  assert.deepEqual(chunks, chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[2]", "page[4]"] }));
  assert.deepEqual(chunkApprovedScope(source, { kind: "whole_source" }), chunkSource(source));
});

test("old, absent and overlapping location scopes require mapping rather than expanding consent", () => {
  const source = fixture();
  assert.throws(() => chunkApprovedScope(source, { kind: "source_locations", versionId: "v1", locations: ["page[2]"] }), /mapping/);
  assert.throws(() => chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[99]"] }), /absent/);
  source.locations.push({ sourceLocation: "other-object", parsedTextLineStart: 4, parsedTextLineEnd: 4 });
  assert.throws(() => chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[2]"] }), /overlap/);
});

test("identical selected text at different positions has distinct occurrence identity", () => {
  const source = fixture(); source.text = source.text.replace("Approved omega", "Approved alpha");
  source.locations[1]!.parsedTextLineEnd = 3;
  const first = chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[2]"] })[0]!;
  const second = chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[4]"] })[0]!;
  assert.equal(first.textFingerprint, second.textFingerprint);
  assert.notEqual(first.id, second.id);
});


test("long approved ranges retain chunk overlap only within the approved range", () => {
  const source = fixture();
  const approved = Array.from({ length: 160 }, (_, i) => `Approved paragraph ${i}: ` + "evidence ".repeat(20));
  source.text = ["SECRET BEFORE", ...approved, "SECRET AFTER"].join("\n");
  source.locations = [
    { sourceLocation: "page[1]", pageNumber: 1, parsedTextLineStart: 1, parsedTextLineEnd: 1 },
    { sourceLocation: "page[2]", pageNumber: 2, parsedTextLineStart: 2, parsedTextLineEnd: 161 },
    { sourceLocation: "page[3]", pageNumber: 3, parsedTextLineStart: 162, parsedTextLineEnd: 162 },
  ];
  const chunks = chunkApprovedScope(source, { kind: "source_locations", versionId: "v2", locations: ["page[2]"] });
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every(chunk => chunk.lineStart >= 2 && chunk.lineEnd <= 161 && !chunk.text.includes("SECRET")));
  assert.ok(chunks.every(chunk => chunk.pages?.length === 1 && chunk.pages[0] === 2));
  for (let i = 0; i < approved.length; i++) assert.ok(chunks.map(chunk => chunk.text).join("").replace(/\s/g, "").includes(`Approvedparagraph${i}:`));
});
