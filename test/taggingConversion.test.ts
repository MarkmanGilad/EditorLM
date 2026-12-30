import assert from "node:assert/strict";
import { test } from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { followConversion } from "../src/tagging/conversion.js";
import { planDocuments, prepareDocuments, saveDocuments } from "../src/tagging/actions.js";
import { sha } from "../src/tagging/model.js";
import { readTags } from "../src/tagging/store.js";
import { sandbox } from "./taggingFixture.js";

for (const suffix of ["doc", "msg"]) test("verified " + suffix + " conversion follows only the registered primary file", async t => {
  const root = await sandbox(t), source = "sources/דוגמת המרה." + suffix;
  const output = "sources/דוגמת המרה" + (suffix === "doc" ? ".docx" : ".msg-export");
  const converted = output + (suffix === "doc" ? "" : "/email.md");
  const original = "input", body = "synthetic body";
  await fs.writeFile(path.join(root, source), original);
  await processBasicTextSource(root, source);
  const record = (await readSourceRegistry(root)).sources[source]!;
  const operation = { sourceId: record.sourceId, versionId: record.currentVersion, sourceSha256: sha(original) };
  const receipt = { ...operation, schemaVersion: 1, output, source, outputSha256: sha(body),
    files: { "email.md": sha(body), "attachments/note.md": sha("attachment") } };
  assert.equal(await followConversion(root, source, operation, JSON.stringify(receipt)), false);
  const batch = await prepareDocuments(root, [source]);
  const plan = planDocuments(batch, [{ create: "מכתבים" }]);
  await saveDocuments(root, batch, plan);
  const before = readTags(root);
  if (suffix === "msg") {
    await fs.mkdir(path.join(root, output, "attachments"), { recursive: true });
    const attachment = output + "/attachments/note.md";
    await fs.writeFile(path.join(root, attachment), "attachment");
    await processBasicTextSource(root, attachment);
  }
  await fs.writeFile(path.join(root, converted), body);
  await processBasicTextSource(root, converted);
  assert.equal((await followConversion(root, source, operation, JSON.stringify(receipt)).catch(() => false)), false);
  await fs.unlink(path.join(root, source));
  for (const wrong of [{ sourceId: "different" }, { versionId: "v7" }, { sourceSha256: sha(body) },
    { output: output + "/attachments" }, { outputSha256: sha("wrong"), files: {} }])
    assert.equal(await followConversion(root, source, operation, JSON.stringify({ ...receipt, ...wrong })), false);
  assert.equal(readTags(root).token, before.token);
  assert.equal(await followConversion(root, source, operation, JSON.stringify(receipt)), true);
  const saved = readTags(root);
  const doc = saved.documents.get(plan.ids[0]!)!;
  assert.equal(saved.documents.size, 1);
  assert.equal(doc.path, converted);
  assert.equal(doc.sourceId, (await readSourceRegistry(root)).sources[converted]!.sourceId);
  assert.deepEqual(doc.links, before.documents.get(doc.id)!.links);
  assert.equal(doc.convertedFrom?.path, source);
  assert.equal(doc.convertedFrom?.hash, sha(original));
  assert.equal(await followConversion(root, source, operation, JSON.stringify(receipt)), false);
  assert.equal(readTags(root).token, saved.token);
});
