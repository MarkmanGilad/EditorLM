import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { initializeTestProject as initializeProject } from "./projectFixture.js";

test("approved retained regulations use ordinary HTML source processing without altering the retained law", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-regulations-source-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const retained = join(root, ".editorlm/law/impairment-schedule/DisabilityStatue.html");
    // Simulate a retained original; core setup no longer provisions law.
    await mkdir(join(root, ".editorlm/law/impairment-schedule"), { recursive: true });
    await copyFile(join("resources", "Law", "DisabilityStatue.html"), retained);
    const original = await readFile(retained);
    const source = "sources/regulations/DisabilityStatue.html";
    await mkdir(join(root, "sources/regulations"));
    await copyFile(retained, join(root, source));
    await promisify(execFile)("python", [join(root, ".editorlm/tools/extract-html.py"), "--project-root", root, "--source", source]);
    const registry = JSON.parse(await readFile(join(root, ".editorlm/state/source-registry.json"), "utf8"));
    const processed = registry.sources[source].lastProcessed;
    const text = await readFile(join(root, processed.parsedTextPath), "utf8");
    assert.ok(text.length > 10000, "the regulations must produce usable canonical text");
    const locations = await readFile(join(root, processed.locationMapPath), "utf8");
    assert.ok(locations.includes(source), "locations refer to the approved registered copy");
    assert.deepEqual(await readFile(retained), original);
    assert.deepEqual(await readFile(join(root, source)), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
