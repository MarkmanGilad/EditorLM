import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import {
  canonicalEvidenceSourcePath,
  isEvidenceSourcePath,
  isReservedSourceMaterialPath,
  requireCanonicalEvidenceSourcePaths,
} from "../src/core/projectLayout.js";

const execFileAsync = promisify(execFile);

interface SourcePathFixture {
  path: string;
  canonical: string | null;
}

async function readFixtures(): Promise<SourcePathFixture[]> {
  return JSON.parse(await readFile(join("test", "fixtures", "source-paths.json"), "utf8")) as SourcePathFixture[];
}

test("TypeScript and Python apply the same evidence-source path contract", async () => {
  const fixtures = await readFixtures();
  for (const fixture of fixtures) {
    assert.equal(canonicalEvidenceSourcePath(fixture.path, 2) ?? null, fixture.canonical, fixture.path);
    assert.equal(isEvidenceSourcePath(fixture.path, 2), fixture.canonical !== null, fixture.path);
  }

  const root = await mkdtemp(join(tmpdir(), "editorlm-path-contract-"));
  try {
    const moduleDirectory = join(root, "tools");
    await mkdir(join(root, ".editorlm"), { recursive: true });
    await mkdir(moduleDirectory, { recursive: true });
    await writeFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "layout_version: 2\n", "utf8");
    await writeFile(
      join(moduleDirectory, "project_layout.py"),
      await readFile(join("resources", "project-shell", "tools", "project_layout.py")),
    );
    const program = [
      "import json, pathlib, sys",
      "sys.path.insert(0, sys.argv[1])",
      "from project_layout import require_evidence_source",
      "root = pathlib.Path(sys.argv[2])",
      "cases = json.loads(sys.argv[3])",
      "results = []",
      "for value in cases:",
      "    try: results.append(require_evidence_source(root, value))",
      "    except ValueError: results.append(None)",
      "print(json.dumps(results))",
    ].join("\n");
    const execution = await execFileAsync("python", [
      "-c", program, moduleDirectory, root, JSON.stringify(fixtures.map((fixture) => fixture.path)),
    ]);
    assert.deepEqual(JSON.parse(execution.stdout), fixtures.map((fixture) => fixture.canonical));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("noncanonical registry keys fail visibly instead of disappearing", () => {
  assert.deepEqual(
    requireCanonicalEvidenceSourcePaths(["sources/b.pdf", "sources/a.pdf"], 2),
    ["sources/a.pdf", "sources/b.pdf"],
  );
  assert.throws(
    () => requireCanonicalEvidenceSourcePaths(["sources/a.pdf", "Sources/legacy.pdf"], 2),
    /noncanonical or unsafe paths: Sources\/legacy\.pdf.*Re-register these sources/,
  );
});

test("reserved source folders use the canonical source-path syntax", () => {
  assert.equal(isReservedSourceMaterialPath("sources/templates/a.docx", 2), true);
  assert.equal(isReservedSourceMaterialPath("sources\\Examples\\a.docx", 2), true);
  assert.equal(isReservedSourceMaterialPath("sources/templates/a.docx", 1), false);
  assert.equal(isReservedSourceMaterialPath("Sources/templates/a.docx", 2), false);
  assert.equal(isReservedSourceMaterialPath("sources/./templates/a.docx", 2), false);
  assert.equal(isReservedSourceMaterialPath("sources//templates/a.docx", 2), false);
  assert.equal(isReservedSourceMaterialPath("/sources/templates/a.docx", 2), false);
});
