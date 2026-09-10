import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { refreshManagedProjectMap } from "../src/project/projectAssets.js";
import { initializeTestProject } from "./projectFixture.js";

test("managed map names the visible medical index without creating or editing user documents", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "medical-map-"));
  try {
    await initializeTestProject(root);
    await refreshManagedProjectMap(root, 2);
    const index = path.join(root, "work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md");
    const map = await fs.readFile(path.join(root, ".editorlm/PROJECT_MAP.md"), "utf8");
    assert.ok(map.includes("work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md"));
    assert.ok(!map.includes("{{MEDICAL_EVIDENCE_INDEX}}"));
    await assert.rejects(fs.access(index));
    const content = "User evidence and [reference](relative.md#finding)";
    await fs.writeFile(index, content);
    await refreshManagedProjectMap(root, 2);
    assert.equal(await fs.readFile(index, "utf8"), content);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
