import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const { verifyLiveRelease, promote } = createRequire(resolve("package.json"))("./scripts/promote-installers.cjs");
const expected = [{ id: "editorlm.core", version: "2.2.0", components: [{ skills: ["new-core"] }] }];
const healthy = { status: "ok", skillCatalogRevision: "156", datasetVersion: "1.0.1" };

test("installer publication refuses old services, missing releases, altered declarations and failed authenticated access", async () => {
  for (const failure of ["old-service", "old-dataset", "old-catalog", "altered", "unauthorized"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-publication-"));
    const candidate = join(root, "release", "candidates");
    const names = ["editorlm-2.5.0.vsix", "EditorLM-Setup-2.5.0.exe"];
    try {
      await fs.mkdir(candidate, { recursive: true });
      for (const name of names) await fs.writeFile(join(candidate, name), `candidate ${name}`);
      const verify = () => verifyLiveRelease({ expected, catalogRevision: "156", datasetVersion: "1.0.1",
        readHealth: async () => ({ ...healthy, ...(failure === "old-service" ? { skillCatalogRevision: "149" } : {}),
          ...(failure === "old-dataset" ? { datasetVersion: "1.0.0" } : {}) }),
        readCatalog: async () => {
          if (failure === "unauthorized") throw Error("authentication required");
          if (failure === "old-catalog") return [{ ...expected[0], version: "2.1.0" }];
          if (failure === "altered") return [{ ...expected[0], components: [] }];
          return expected;
        } });
      await assert.rejects(promote({ root, version: "2.5.0", verify, validateArtifacts: async () => {} }));
      assert.deepEqual(await fs.readdir(join(root, "release")), ["candidates"]);
      for (const name of names) assert.equal(await fs.readFile(join(candidate, name), "utf8"), `candidate ${name}`);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});

test("installer publication rechecks live state on retry and preserves different bytes of an existing version", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-publication-pass-"));
  const candidate = join(root, "release", "candidates");
  let checks = 0;
  const verify = async () => { checks++; return verifyLiveRelease({ expected, catalogRevision: "156", datasetVersion: "1.0.1",
    readHealth: async () => healthy, readCatalog: async () => expected }); };
  try {
    await fs.mkdir(candidate, { recursive: true });
    await fs.writeFile(join(candidate, "editorlm-2.5.0.vsix"), "VSIX");
    await fs.writeFile(join(candidate, "EditorLM-Setup-2.5.0.exe"), "EXE");
    for (let i = 0; i < 2; i++) {
      const receipt = await promote({ root, version: "2.5.0", verify, validateArtifacts: async () => {} });
      assert.equal(receipt.artifacts.length, 2);
      assert.equal(await fs.readFile(join(root, "release", "EditorLM-Setup-2.5.0.exe"), "utf8"), "EXE");
    }
    assert.equal(checks, 2);
    await fs.writeFile(join(candidate, "editorlm-2.5.0.vsix"), "different VSIX");
    await assert.rejects(promote({ root, version: "2.5.0", verify, validateArtifacts: async () => {} }), /different bytes/);
    assert.equal(await fs.readFile(join(root, "release", "editorlm-2.5.0.vsix"), "utf8"), "VSIX");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
