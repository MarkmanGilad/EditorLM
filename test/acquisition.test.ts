import assert from "node:assert/strict";
import test from "node:test";
import { validatedAcquisition } from "../src/sources/acquisition.js";

test("acquisition binds a public file to its original bytes and exact repository revision", () => {
  const sha = "a".repeat(64), commit = "b".repeat(40);
  const fields = { acquiredSourceSha256: sha, repositoryUrl: "https://github.com/owner/repo", commitSha: commit,
    repositoryPath: "lessons/lesson 1.ipynb", sourceUrl: `https://raw.githubusercontent.com/owner/repo/${commit}/lessons/lesson%201.ipynb` };
  assert.equal(validatedAcquisition(fields, sha).commitSha, commit);
  for (const change of [{ acquiredSourceSha256: "c".repeat(64) }, { commitSha: "main" },
    { repositoryPath: "../secret" }, { sourceUrl: `https://raw.githubusercontent.com/other/repo/${commit}/lessons/lesson%201.ipynb` },
    { sourceUrl: "https://user:secret@github.com/owner/repo" }, { unexpected: true }]) {
    assert.throws(() => validatedAcquisition({ ...fields, ...change }, sha));
  }
  const colab = { sourceUrl: "https://colab.research.google.com/drive/public_id", acquiredSourceSha256: sha };
  assert.deepEqual(validatedAcquisition(colab, sha), colab);
  assert.throws(() => validatedAcquisition({ ...colab, commitSha: commit }, sha));
});
