import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
const reset = createRequire(resolve("package.json"))("./scripts/reset-owner-test-account.cjs");
const target = "77000000-0000-4000-8000-000000000001";

test("legacy owner reset is preview-only and refuses every mutation before provider access", () => {
  assert.deepEqual(reset.options([]), { mode: "preview" });
  assert.deepEqual(reset.options(["--preview"]), { mode: "preview" });
  for (const args of [["--apply"], ["--rehearse"], ["--preview", "--all"],
    ["--apply", "--account", target, "--confirm-email", "markman.gilad@gmail.com"],
    ["--apply", "--account", target, "--confirm-email", "gilad@markman.co.il"]]) {
    assert.throws(() => reset.options(args), /retired_use_private_cloud_test_reset/);
  }
  assert.equal(reset.deleteSql, undefined);
});

test("legacy preview remains scoped and cannot alter accounting, Auth or project data", () => {
  assert.match(reset.previewSql, /begin read only;/);
  assert.match(reset.previewSql, /lower\(u\.email\)='markman\.gilad@gmail\.com'/);
  assert.doesNotMatch(reset.previewSql, /\b(delete|update|insert|truncate|drop)\s/i);
});
