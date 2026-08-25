import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { buildEvidencePdfTool } from "../src/project/evidencePdfTool.js";
import { initializeProject } from "../src/project/projectInitializer.js";

const execFileAsync = promisify(execFile);

test("Stage 9 evidence tool builds exactly the approved original pages with an auditable manifest", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-pdf-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await Promise.all(["draft", "deliverables"].map((folder) => mkdir(path.join(root, folder), { recursive: true })));
    const first = path.join(root, "sources", "first.pdf");
    const second = path.join(root, "sources", "second.pdf");
    await createPdf(first, [[200, 300], [210, 310]]);
    await createPdf(second, [[400, 500]]);
    const originals = [await readFile(first), await readFile(second)];
    await registerSources(root, ["sources/first.pdf", "sources/second.pdf"]);
    const selectionPath = path.join(root, "draft", "selection.json");
    await writeFile(selectionPath, JSON.stringify({
      schemaVersion: 1,
      outputPath: "deliverables/Medical_Evidence.pdf",
      pages: [
        { sourcePath: "sources/first.pdf", pageNumber: 2, reason: "Continued clinical finding" },
        { sourcePath: "sources/second.pdf", pageNumber: 1, reason: "Supporting test" },
      ],
    }, null, 2));

    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    assert.equal(await readFile(toolPath, "utf8"), buildEvidencePdfTool());
    await execFileAsync("python", [toolPath, "--project-root", root, "--selection", "draft/selection.json"]);

    const outputPath = path.join(root, "deliverables", "Medical_Evidence.pdf");
    const manifestPath = path.join(root, "deliverables", "Medical_Evidence.manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.selectionPath, "draft/selection.json");
    assert.match(manifest.selectionSha256, /^[a-f0-9]{64}$/);
    assert.match(manifest.outputSha256, /^[a-f0-9]{64}$/);
    assert.equal(manifest.copyMethod, "original-pdf-page-objects");
    assert.equal(manifest.byteIdenticalToSources, false);
    assert.equal(manifest.cryptographicSignatureValidityPreserved, false);
    assert.deepEqual(manifest.pages.map((entry: { sourcePath: string; sourcePage: number; outputPage: number }) =>
      [entry.sourcePath, entry.sourcePage, entry.outputPage]), [
      ["sources/first.pdf", 2, 1],
      ["sources/second.pdf", 1, 2],
    ]);
    assert.deepEqual(await pdfPageSizes(outputPath), [[210, 310], [400, 500]]);
    assert.deepEqual(await readFile(first), originals[0]);
    assert.deepEqual(await readFile(second), originals[1]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool rejects changed sources and destinations outside deliverables", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-boundary-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await Promise.all(["draft", "deliverables"].map((folder) => mkdir(path.join(root, folder), { recursive: true })));
    const source = path.join(root, "sources", "first.pdf");
    await createPdf(source, [[200, 300]]);
    await registerSources(root, ["sources/first.pdf"]);
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");

    await writeFile(path.join(root, "draft", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "draft/not-a-deliverable.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", "draft/selection.json"]),
      /beneath deliverables/,
    );

    await writeFile(path.join(root, "draft", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "deliverables/Evidence.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    await createPdf(source, [[210, 310]]);
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", "draft/selection.json"]),
      /Source changed after registration/,
    );
    await assert.rejects(stat(path.join(root, "deliverables", "Evidence.pdf")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool rejects duplicate pages and publishes no partial pair", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-reject-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await Promise.all(["draft", "deliverables"].map((folder) => mkdir(path.join(root, folder), { recursive: true })));
    await createPdf(path.join(root, "sources", "first.pdf"), [[200, 300]]);
    await registerSources(root, ["sources/first.pdf"]);
    await writeFile(path.join(root, "draft", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "deliverables/Evidence.pdf",
      pages: [
        { sourcePath: "sources/first.pdf", pageNumber: 1, reason: "One" },
        { sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Duplicate" },
      ],
    }));
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", "draft/selection.json"]),
      /Duplicate source page/,
    );
    await assert.rejects(stat(path.join(root, "deliverables", "Evidence.pdf")));
    await assert.rejects(stat(path.join(root, "deliverables", "Evidence.manifest.json")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool recovers an owned orphan after a hard mid-publication interruption", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-interrupt-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await Promise.all(["draft", "deliverables"].map((folder) => mkdir(path.join(root, folder), { recursive: true })));
    await createPdf(path.join(root, "sources", "first.pdf"), [[200, 300]]);
    await registerSources(root, ["sources/first.pdf"]);
    await writeFile(path.join(root, "draft", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "deliverables/Evidence.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await assert.rejects(execFileAsync("python", [toolPath, "--project-root", root, "--selection", "draft/selection.json"], {
      env: { ...process.env, EDITORLM_TEST_MODE: "1", EDITORLM_TEST_INTERRUPT_AFTER_MANIFEST: "1" },
    }));
    await stat(path.join(root, "deliverables", "Evidence.manifest.json"));
    await stat(path.join(root, "deliverables", ".Evidence.pdf.editorlm-publish.json"));
    await assert.rejects(stat(path.join(root, "deliverables", "Evidence.pdf")));

    await execFileAsync("python", [toolPath, "--project-root", root, "--selection", "draft/selection.json"]);
    await stat(path.join(root, "deliverables", "Evidence.pdf"));
    await stat(path.join(root, "deliverables", "Evidence.manifest.json"));
    await assert.rejects(stat(path.join(root, "deliverables", ".Evidence.pdf.editorlm-publish.json")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function createPdf(target: string, sizes: Array<[number, number]>): Promise<void> {
  await execFileAsync("python", ["-c", [
    "from pypdf import PdfWriter",
    "import json,sys",
    "w=PdfWriter()",
    "[w.add_blank_page(width=a,height=b) for a,b in json.loads(sys.argv[2])]",
    "f=open(sys.argv[1],'wb');w.write(f);f.close()",
  ].join(";"), target, JSON.stringify(sizes)]);
}

async function pdfPageSizes(target: string): Promise<Array<[number, number]>> {
  const { stdout } = await execFileAsync("python", ["-c", [
    "from pypdf import PdfReader",
    "import json,sys",
    "r=PdfReader(sys.argv[1])",
    "print(json.dumps([[int(p.mediabox.width),int(p.mediabox.height)] for p in r.pages]))",
  ].join(";"), target]);
  return JSON.parse(stdout.trim());
}

async function registerSources(root: string, relativePaths: string[]): Promise<void> {
  const records: Record<string, unknown> = {};
  for (const relativePath of relativePaths) {
    const info = await stat(path.join(root, ...relativePath.split("/")));
    records[relativePath] = {
      format: "pdf",
      lastProcessed: { sourceModifiedAtMs: info.mtimeMs, sourceSizeBytes: info.size },
      lastAttempt: { outcome: "processed" },
    };
  }
  await writeFile(path.join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    sources: records,
  }, null, 2));
}
