import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

test("RTF text destinations, encodings, logical provenance and malformed-input rejection", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/rtf_extraction_test.py"], { timeout: 30_000 });
  assert.match(result.stderr, /Ran 5 tests/);
  assert.match(result.stderr, /OK/);
});

test("CSV encoding and binary XLS text, locations and raw-value limitations", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/tabular_extraction_test.py"], { timeout: 30_000 });
  assert.match(result.stderr, /Ran 4 tests/);
  assert.match(result.stderr, /OK/);
});
