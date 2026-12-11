import assert from "node:assert/strict";
import test from "node:test";
import { matchesDisplayedReleases } from "../src/capabilities/directSetupApproval.js";

test("one-click settings covers only the exact displayed package versions", () => {
  const displayed = [{ id: "editorlm.core", version: "2.3.5" }, { id: "provider.codex", version: "1.4.0" }];
  assert.equal(matchesDisplayedReleases(displayed, [...displayed].reverse()), true);
  assert.equal(matchesDisplayedReleases(displayed, [{ ...displayed[0], version: "2.3.6" }, displayed[1]]), false);
  assert.equal(matchesDisplayedReleases(displayed, [displayed[0]]), false);
  assert.equal(matchesDisplayedReleases(displayed, [displayed[0], displayed[0]]), false);
  const shownAsset = { ...displayed[0], assets: [{ path: "package.zip", size: 100, sha256: "before" }] };
  const changedAsset = { ...displayed[0], assets: [{ path: "package.zip", size: 100, sha256: "after" }] };
  assert.equal(matchesDisplayedReleases([shownAsset], [changedAsset]), false);
});
