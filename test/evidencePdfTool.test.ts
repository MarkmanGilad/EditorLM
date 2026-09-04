import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { initializeTestProject as initializeProject } from "./projectFixture.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

const execFileAsync = promisify(execFile);

async function buildPacket(root: string, toolPath: string): Promise<void> {
  if (process.env.EDITORLM_TEST_PRIVATE_RUNTIME === "1") {
    await new ManagedToolService(root, async () => {}).buildEvidencePdf(".editorlm/tmp/selection.json");
  } else {
    await execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]);
  }
}

function evidenceManifestPath(root: string, outputPath: string): string {
  const outputId = createHash("sha256").update(outputPath).digest("hex").slice(0, 16);
  return path.join(root, ".editorlm", "knowledge", "evidence", `${outputId}.manifest.json`);
}

function evidenceTransactionPath(root: string, outputPath: string): string {
  const outputId = createHash("sha256").update(outputPath).digest("hex").slice(0, 16);
  return path.join(root, ".editorlm", "tmp", "evidence-publish", `${outputId}.json`);
}

test("Stage 9 evidence tool builds exactly the approved original pages with an auditable manifest", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-pdf-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(path.join(root, "work"), { recursive: true });
    const first = path.join(root, "sources", "first.pdf");
    const second = path.join(root, "sources", "second.pdf");
    await createPdf(first, [[200, 300], [210, 310]]);
    await createPdf(second, [[400, 500]]);
    const originals = [await readFile(first), await readFile(second)];
    await registerSources(root, ["sources/first.pdf", "sources/second.pdf"]);
    const selectionPath = path.join(root, ".editorlm", "tmp", "selection.json");
    await writeFile(selectionPath, JSON.stringify({
      schemaVersion: 1,
      outputPath: "work/Medical_Evidence.pdf",
      pages: [
        { sourcePath: "sources/first.pdf", pageNumber: 2, reason: "Continued clinical finding" },
        { sourcePath: "sources/second.pdf", pageNumber: 1, reason: "Supporting test" },
      ],
    }, null, 2));

    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    assert.equal(
      await readFile(toolPath, "utf8"),
      await readFile(path.join("resources", "project-shell", "tools", "build-evidence-pdf.py"), "utf8"),
    );
    await buildPacket(root, toolPath);

    const outputPath = path.join(root, "work", "Medical_Evidence.pdf");
    const manifestPath = evidenceManifestPath(root, "work/Medical_Evidence.pdf");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.selectionPath, ".editorlm/tmp/selection.json");
    assert.match(manifest.selectionSha256, /^[a-f0-9]{64}$/);
    assert.match(manifest.outputSha256, /^[a-f0-9]{64}$/);
    assert.equal(manifest.copyMethod, "original-pdf-page-objects");
    assert.equal(manifest.pages[0].type, undefined);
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

test("Stage 9 evidence tool builds ordered section covers and permits a source page in different sections", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-sections-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(path.join(root, ".editorlm", "tmp", "covers"), { recursive: true });
    const source = path.join(root, "sources", "first.pdf");
    const firstCover = path.join(root, ".editorlm", "tmp", "covers", "first.pdf");
    const secondCover = path.join(root, ".editorlm", "tmp", "covers", "second.pdf");
    await createPdf(source, [[200, 300]]);
    await createPdf(firstCover, [[310, 410]]);
    await createPdf(secondCover, [[320, 420]]);
    const original = await readFile(source);
    await registerSources(root, ["sources/first.pdf"]);
    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 2,
      outputPath: "work/Sectioned_Evidence.pdf",
      sections: [
        {
          id: "condition-one",
          title: "Condition one",
          summary: "First concise summary.",
          coverPdfPath: ".editorlm/tmp/covers/first.pdf",
          pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Supports condition one" }],
        },
        {
          id: "condition-two",
          title: "Condition two",
          summary: "Second concise summary.",
          coverPdfPath: ".editorlm/tmp/covers/second.pdf",
          pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Also supports condition two" }],
        },
      ],
    }, null, 2));

    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await buildPacket(root, toolPath);

    const outputPath = path.join(root, "work", "Sectioned_Evidence.pdf");
    const manifest = JSON.parse(await readFile(evidenceManifestPath(root, "work/Sectioned_Evidence.pdf"), "utf8"));
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.copyMethod, "section-cover-and-original-pdf-page-objects");
    assert.deepEqual(await pdfPageSizes(outputPath), [[310, 410], [200, 300], [320, 420], [200, 300]]);
    assert.deepEqual(manifest.pages.map((entry: { type: string; sectionId: string; outputPage: number; sourcePage?: number }) =>
      [entry.type, entry.sectionId, entry.outputPage, entry.sourcePage ?? null]), [
      ["cover", "condition-one", 1, null],
      ["source", "condition-one", 2, 1],
      ["cover", "condition-two", 3, null],
      ["source", "condition-two", 4, 1],
    ]);
    assert.deepEqual(manifest.sections.map((section: { id: string; outputPageStart: number; outputPageEnd: number; sourcePageCount: number }) =>
      [section.id, section.outputPageStart, section.outputPageEnd, section.sourcePageCount]), [
      ["condition-one", 1, 2, 1],
      ["condition-two", 3, 4, 1],
    ]);
    assert.deepEqual(await readFile(source), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool validates section covers and rejects duplicates inside one section", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-section-boundary-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(path.join(root, ".editorlm", "tmp", "covers"), { recursive: true });
    await createPdf(path.join(root, "sources", "first.pdf"), [[200, 300]]);
    await createPdf(path.join(root, ".editorlm", "tmp", "covers", "two-pages.pdf"), [[300, 400], [300, 400]]);
    await registerSources(root, ["sources/first.pdf"]);
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    const baseSection = {
      id: "condition",
      title: "Condition",
      summary: "Summary",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    };

    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 2,
      outputPath: "work/Evidence.pdf",
      sections: [{ ...baseSection, coverPdfPath: "sources/first.pdf" }],
    }));
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]),
      /beneath \.editorlm/,
    );

    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 2,
      outputPath: "work/Evidence.pdf",
      sections: [{ ...baseSection, coverPdfPath: ".editorlm/tmp/covers/two-pages.pdf" }],
    }));
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]),
      /exactly one page/,
    );

    await createPdf(path.join(root, ".editorlm", "tmp", "covers", "one-page.pdf"), [[300, 400]]);
    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 2,
      outputPath: "work/Evidence.pdf",
      sections: [{
        ...baseSection,
        coverPdfPath: ".editorlm/tmp/covers/one-page.pdf",
        pages: [...baseSection.pages, { ...baseSection.pages[0], reason: "Duplicate" }],
      }],
    }));
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]),
      /Duplicate source page/,
    );
    await assert.rejects(stat(path.join(root, "work", "Evidence.pdf")));
    await assert.rejects(stat(evidenceManifestPath(root, "work/Evidence.pdf")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool rejects changed sources and destinations outside work", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-boundary-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(path.join(root, "work"), { recursive: true });
    const source = path.join(root, "sources", "first.pdf");
    await createPdf(source, [[200, 300]]);
    await registerSources(root, ["sources/first.pdf"]);
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");

    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "sources/not-a-work-output.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]),
      /beneath work/,
    );

    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "work/Evidence.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    await createPdf(source, [[210, 310]]);
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]),
      /Source changed after registration/,
    );
    await assert.rejects(stat(path.join(root, "work", "Evidence.pdf")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool rejects duplicate pages and publishes no partial pair", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-reject-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(path.join(root, "work"), { recursive: true });
    await createPdf(path.join(root, "sources", "first.pdf"), [[200, 300]]);
    await registerSources(root, ["sources/first.pdf"]);
    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "work/Evidence.pdf",
      pages: [
        { sourcePath: "sources/first.pdf", pageNumber: 1, reason: "One" },
        { sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Duplicate" },
      ],
    }));
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await assert.rejects(
      execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]),
      /Duplicate source page/,
    );
    await assert.rejects(stat(path.join(root, "work", "Evidence.pdf")));
    await assert.rejects(stat(evidenceManifestPath(root, "work/Evidence.pdf")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 9 evidence tool recovers an owned orphan after a hard mid-publication interruption", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "editorlm-evidence-interrupt-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(path.join(root, "work"), { recursive: true });
    await createPdf(path.join(root, "sources", "first.pdf"), [[200, 300]]);
    await registerSources(root, ["sources/first.pdf"]);
    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 1,
      outputPath: "work/Evidence.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await assert.rejects(execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"], {
      env: { ...process.env, EDITORLM_TEST_MODE: "1", EDITORLM_TEST_INTERRUPT_AFTER_MANIFEST: "1" },
    }));
    await stat(evidenceManifestPath(root, "work/Evidence.pdf"));
    await stat(evidenceTransactionPath(root, "work/Evidence.pdf"));
    await assert.rejects(stat(path.join(root, "work", "Evidence.pdf")));

    await execFileAsync("python", [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"]);
    await stat(path.join(root, "work", "Evidence.pdf"));
    await stat(evidenceManifestPath(root, "work/Evidence.pdf"));
    await assert.rejects(stat(evidenceTransactionPath(root, "work/Evidence.pdf")));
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
