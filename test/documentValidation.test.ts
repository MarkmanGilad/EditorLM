import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("cross-document local links preserve targets and distinguish unchecked scopes", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/local_document_links_test.py"]);
  assert.match(result.stderr, /Ran 4 tests/);
  assert.match(result.stderr, /OK/);
});

test("existing HTML/PDF validation checks local targets and preserves inputs", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/document_validation_test.py"]);
  assert.match(result.stderr, /Ran 4 tests/);
  assert.match(result.stderr, /OK/);
});

test("document validation routes existing artifacts and rejects conflicting arguments", async () => {
  const service = new ManagedToolService(process.cwd(), async () => {});
  const calls: Array<{script: string; args: string[]}> = [];
  Object.assign(service, { run: async (script: string, args: string[]) => { calls.push({script, args}); return {}; } });
  await service.finalizeDocument("work/existing.html", undefined, "html", "validate");
  await service.finalizeDocument("work/existing.pdf", undefined, "pdf", "validate");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ["--source", "work/existing.html", "--format", "html", "--mode", "validate"]);
  await assert.rejects(service.finalizeDocument("work/existing.html", "work/new.html", "html", "validate"));
  await assert.rejects(service.finalizeDocument("work/existing.html", undefined, "html"));
  await assert.rejects(service.finalizeDocument("sources/original.pdf", undefined, "pdf", "validate"));
  await assert.rejects(service.finalizeDocument("work/existing.pdf", undefined, "html", "validate"));
  await assert.rejects(service.finalizeDocument("work/existing.pdf", undefined, "pdf", null));
  assert.equal(calls.length, 2);
});
