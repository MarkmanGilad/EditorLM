import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { acceptUsageConsent, editorLmApplicationDataRoot, hasUsageConsent } from "../src/core/usageConsent.js";

test("EditorLM uses the standard macOS application-support folder", () => {
  const root = editorLmApplicationDataRoot("darwin", {}, "/Users/tester").replaceAll("\\", "/");
  assert.equal(root, "/Users/tester/Library/Application Support");
});

test("EditorLM records both required usage acknowledgements in one user-level consent", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-consent-"));
  const consentPath = join(root, "state", "usage-consent.json");
  try {
    assert.equal(await hasUsageConsent(consentPath), false);
    await acceptUsageConsent(consentPath);
    await writeFile(consentPath, JSON.stringify({
      schemaVersion: 2,
      chatGptAccountAccepted: true,
      editorLmTokenCostsAccepted: true,
    }), "utf8");
    assert.equal(await hasUsageConsent(consentPath), false);

    await acceptUsageConsent(consentPath);
    assert.equal(await hasUsageConsent(consentPath), true);
    const stored = JSON.parse(await readFile(consentPath, "utf8")) as Record<string, unknown>;
    assert.deepEqual(stored, {
      schemaVersion: 2,
      chatGptAccountAccepted: true,
      editorLmTokenCostsAccepted: true,
      codexToolsAccepted: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
