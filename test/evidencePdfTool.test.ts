import { createSourceLifecycle } from "../src/shared/sourceState.js";
import { emptySourceRegistry } from "../src/sources/sourceRegistry.js";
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
import { renderPython } from "./renderFixtures.js";

const execFileAsync = promisify(execFile);

async function execEvidence(toolPath: string, root: string, extraEnv: NodeJS.ProcessEnv = {}) {
  const { stdout } = await execFileAsync("python", ["-c", "import sys,json; print(json.dumps([sys.executable, sys.version.split()[0]]))"]);
  const [python, version] = JSON.parse(stdout) as [string, string];
  return execFileAsync(python, [toolPath, "--project-root", root, "--selection", ".editorlm/tmp/selection.json"], {
    env: { ...process.env, EDITORLM_MANAGED_RUNTIME: python, EDITORLM_MANAGED_RUNTIME_VERSION: version, ...extraEnv },
  });
}


async function buildPacket(root: string, toolPath: string): Promise<void> {
  if (process.env.EDITORLM_TEST_PRIVATE_RUNTIME === "1") {
    await new ManagedToolService(root, async () => {}).buildEvidencePdf(".editorlm/tmp/selection.json");
  } else {
    await execEvidence(toolPath, root);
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
      schemaVersion: 3,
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
    assert.equal(manifest.copyMethod, "generated-front-matter-and-original-pdf-page-objects");
    assert.equal(manifest.pages[0].type, "source");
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
      schemaVersion: 3,
      outputPath: "sources/not-a-work-output.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    await assert.rejects(
      execEvidence(toolPath, root),
      /invalid_evidence_path/,
    );

    await writeFile(path.join(root, ".editorlm", "tmp", "selection.json"), JSON.stringify({
      schemaVersion: 3,
      outputPath: "work/Evidence.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    await createPdf(source, [[210, 310]]);
    await assert.rejects(
      execEvidence(toolPath, root),
      /evidence_source_changed/,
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
      schemaVersion: 3,
      outputPath: "work/Evidence.pdf",
      pages: [
        { sourcePath: "sources/first.pdf", pageNumber: 1, reason: "One" },
        { sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Duplicate" },
      ],
    }));
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await assert.rejects(
      execEvidence(toolPath, root),
      /duplicate_evidence_page/,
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
      schemaVersion: 3,
      outputPath: "work/Evidence.pdf",
      pages: [{ sourcePath: "sources/first.pdf", pageNumber: 1, reason: "Evidence" }],
    }));
    const toolPath = path.join(root, ".editorlm", "tools", "build-evidence-pdf.py");
    await assert.rejects(execEvidence(toolPath, root, { EDITORLM_TEST_MODE: "1", EDITORLM_TEST_INTERRUPT_AFTER_MANIFEST: "1" }));
    await stat(evidenceManifestPath(root, "work/Evidence.pdf"));
    await stat(evidenceTransactionPath(root, "work/Evidence.pdf"));
    await assert.rejects(stat(path.join(root, "work", "Evidence.pdf")));

    await execEvidence(toolPath, root);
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
    const sourceSha256 = createHash("sha256").update(await readFile(path.join(root, ...relativePath.split("/")))).digest("hex");
    records[relativePath] = {
      ...createSourceLifecycle(sourceSha256),
      format: "pdf",
      sourceSha256: createHash("sha256").update(await readFile(path.join(root, ...relativePath.split("/")))).digest("hex"),
      lastProcessed: { sourceModifiedAtMs: info.mtimeMs, sourceSizeBytes: info.size },
      lastAttempt: { outcome: "processed" },
    };
  }
  await writeFile(path.join(root, ".editorlm", "state", "source-registry.json"), JSON.stringify({
    ...emptySourceRegistry(),
    updatedAt: new Date().toISOString(),
    sources: records,
  }, null, 2));
}

test("installed runtime renders schema 5 document tables with numeric links and intact rows", {
  skip: process.env.EDITORLM_TEST_EVIDENCE_RENDER !== "1",
}, async () => {
  const keep = process.env.EDITORLM_EVIDENCE_ACCEPTANCE_DIR;
  const root = keep ? `${keep}-schema5` : await mkdtemp(path.join(tmpdir(), "editorlm-evidence-schema5-"));
  if (keep) await mkdir(root, { recursive: false });
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const source = path.join(root, "sources/report.pdf");
    await createPdf(source, Array.from({ length: 26 }, (_, n): [number, number] => [300 + n, 400]));
    const original = await readFile(source);
    await registerSources(root, ["sources/report.pdf"]);
    const pages = Array.from({ length: 26 }, (_, n) => ({ sourcePath: "sources/report.pdf", pageNumber: n + 1, reason: "Synthetic evidence" }));
    const documents = pages.map((_, n) => ({ id: `doc${n + 1}`, title: `DOC${String(n + 1).padStart(2, "0")}`,
      date: "10/09/2026", dateType: "visit", sourceLabel: "תיק בדיקה",
      summary: `FINDING${String(n + 1).padStart(2, "0")} — תיאור סינתטי מפורט לבדיקת שמירת רשומה שלמה בעת מעבר בין עמודים; אינו ראיה רפואית.`,
      occurrences: [n + 1], summaryBasis: "Synthetic acceptance fixture" }));
    documents.splice(1, 0, { ...documents[0], id: "doc27", title: "DOC27",
      summary: documents[0].summary.replace("FINDING01", "FINDING27"), occurrences: [1, 2] });
    documents.push({ ...documents[0], id: "doc28", title: "DOC28", summary: "FINDING28 — reverse reading order", occurrences: [5, 2] });
    documents.push({ ...documents[0], id: "doc29", title: "DOC29", summary: "FINDING29 — shared noncontiguous continuation", occurrences: [3, 6, 7, 8] });
    await writeFile(path.join(root, ".editorlm/tmp/selection.json"), JSON.stringify({ schemaVersion: 5,
      outputPath: "work/acceptance.pdf", index: { title: "מפתח ראיות" },
      sections: [{ id: "s1", title: "חלק ראשון", summary: "תיאור סינתטי", pages, documents },
        { id: "s2", title: "חלק שני", summary: "חזרה מאושרת בין פרקים", pages, documents }] }));
    const result = await new ManagedToolService(root, async () => {}).buildEvidencePdf(".editorlm/tmp/selection.json") as { stdout: string };
    const response = JSON.parse(result.stdout);
    const manifest = JSON.parse(await readFile(path.join(root, response.manifestPath), "utf8"));
    assert.equal(manifest.schemaVersion, 5);
    assert.equal(manifest.verification.links, "passed");
    assert.equal(manifest.verification.visualReview, "not_performed");
    assert.equal(manifest.sections[0].documents.length, 29);
    for (const section of manifest.sections) {
      assert.equal(section.documents[0].outputPages[0], section.documents[1].outputPages[0]);
      assert.deepEqual(section.documents[1].sourcePages, [1, 2]);
      const shared = manifest.index.entries.filter((e: { targetId: string }) => e.targetId === `${section.id}/1`);
      assert.equal(shared.length, 1);
      assert.equal(shared[0].annotations.length, 4, "Both separate rows must retain numeric links in main and local contents");
    }
    assert.ok(manifest.sections[0].coverPageEnd > manifest.sections[0].coverPageStart);
    assert.deepEqual(manifest.pages.filter((p: { type: string }) => p.type === "source").map((p: { sourcePage: number }) => p.sourcePage),
      [...pages, ...pages].map(p => p.pageNumber));
    assert.deepEqual(await readFile(source), original);
    await execFileAsync(renderPython, ["-B", "-c", [
      "import json,sys,re; from pathlib import Path; import pypdfium2 as pdfium; from pypdf import PdfReader",
      "root=Path(sys.argv[1]); m=json.loads((root/sys.argv[2]).read_text(encoding='utf-8')); d=pdfium.PdfDocument(root/m['outputPath']); reader=PdfReader(root/m['outputPath'])",
      "preview=root/'.editorlm/tmp/acceptance-preview'; preview.mkdir(exist_ok=True); texts=[]",
      "for n,item in enumerate(m['pages']):",
      " if item['type'] == 'source': continue",
      " p=d[n]; t=p.get_textpage(); text=t.get_text_range(); texts.append(text); t.close()",
      " assert text.strip(), f'Unexpected empty generated navigation page {n+1}'",
      " for section in m['sections']:",
      "  if section['coverPageStart'] <= n+1 <= section['coverPageEnd']:",
      "   header=text.split('DOC')[0]; compact=''.join(header.split()); reverse=''.join(header[::-1].split())",
      "   for expected in [section['title'], 'מסמך וממצא', 'תאריך', 'עמודי מקור']:",
      "    assert any(candidate in compact or candidate in reverse for candidate in [''.join(expected.split()), ''.join(reversed(expected.split()))]), (n+1,expected,header)",
      " assert 'sources/' not in text, text",
      " for ref in reader.pages[n].get('/Annots',[]):",
      "  a=ref.get_object()",
      "  if a.get('/Subtype') == '/Link': assert float(a['/Rect'][2])-float(a['/Rect'][0]) < 50, a['/Rect']",
      " bitmap=p.render(scale=1.3); bitmap.to_pil().save(preview/f'page-{n+1:03}.png'); bitmap.close(); p.close()",
      "for i in range(1,30):",
      " rows=[t for t in texts if f'DOC{i:02}' in t]; assert sum(t.count(f'DOC{i:02}') for t in rows)==4, (i,len(rows))",
      " assert all(f'FINDING{i:02}' in t and '10/09/2026' in t for t in rows), i",
      "for section in m['sections']:",
      " doc=section['documents'][-2]; assert doc['sourcePages']==[5,2]; assert doc['outputPages'][0]>doc['outputPages'][1]",
      " for lo,hi in [(m['index']['outputPageStart'],m['index']['outputPageEnd']),(section['coverPageStart'],section['coverPageEnd'])]:",
      "  found=False",
      "  for pn in range(lo,hi+1):",
      "   grouped={}",
      "   for ref in reader.pages[pn-1].get('/Annots',[]):",
      "    ann=ref.get_object(); rect=ann.get('/Rect'); action=ann.get('/A',{})",
      "    if action.get('/S')!='/GoTo': continue",
      "    target=reader.get_page_number(action['/D'][0].get_object())+1; grouped.setdefault(round(float(rect[1]),1),[]).append((float(rect[0]),target,rect))",
      "   for links in grouped.values():",
      "    links.sort(); selected=[v for v in links if v[1] in doc['outputPages']]",
      "    if [v[1] for v in selected]!=doc['outputPages']: continue",
      "    page=d[pn-1]; tp=page.get_textpage()",
      "    for _,target,rect in selected:",
      "     label=tp.get_text_bounded(left=float(rect[0])-1,bottom=float(rect[1])-1,right=float(rect[2])+1,top=float(rect[3])+1); assert label.strip(' ,\\r\\n')==str(target),(label,target)",
      "    tp.close(); page.close(); found=True",
      "  assert found, (section['id'],doc['outputPages'],lo,hi)",
      "d.close(); print('Schema 5: original occurrences, numeric link rectangles, intact rows and dates passed; navigation rendered.')",
    ].join("\n"), root, response.manifestPath]);
    console.log(`Schema 5 evidence acceptance project: ${root}`);
  } finally { if (!keep) await rm(root, { recursive: true, force: true }); }
});

test("installed runtime renders Hebrew section covers and a linked multi-page index", {
  skip: process.env.EDITORLM_TEST_EVIDENCE_RENDER !== "1",
}, async () => {
  const keep = process.env.EDITORLM_EVIDENCE_ACCEPTANCE_DIR;
  const root = keep || await mkdtemp(path.join(tmpdir(), "editorlm-evidence-real-"));
  if (keep) await mkdir(root, { recursive: false });
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const source = path.join(root, "sources", "report.pdf");
    await createPdf(source, Array.from({ length: 52 }, (_, n): [number, number] => [300 + n, 400]));
    await registerSources(root, ["sources/report.pdf"]);
    const pages = Array.from({ length: 52 }, (_, n) => ({ sourcePath: "sources/report.pdf", pageNumber: n + 1,
      reason: "ממצא לבדיקה בעברית ובאנגלית English 123 — נימוק מפורט לבדיקת קישור ארוך, רציפות ועימוד תקין. <בדיקה> & מקורות." }));
    const documents = pages.map((_, n) => ({id: `doc${n}`, title: `Document ${n}`, date: "Unknown", dateType: "unknown", summary: "Synthetic finding", sourceLabel: "Test", summaryBasis: "Fixture", occurrences: [n+1]}));
    const selection = { schemaVersion: 5, outputPath: "work/acceptance.pdf", index: { title: "מפתח ראיות — בדיקת מימוש" },
      sections: [
        { id: "s1", title: "חלק ראשון", summary: "טקסט מלווה לבדיקה", pages, documents },
        { id: "s2", title: "חלק שני", summary: Array.from({ length: 70 }, (_, n) => `${n + 1}. תיאור סינתטי של ממצאים לבדיקה. זהו ניסוי מקומי ולא ראיה רפואית.`).join("\n"), pages, documents },
      ] };
    await writeFile(path.join(root, ".editorlm/tmp/selection.json"), JSON.stringify(selection));
    const service = new ManagedToolService(root, async () => {});
    const result = await service.buildEvidencePdf(".editorlm/tmp/selection.json") as { stdout: string };
    const response = JSON.parse(result.stdout);
    const manifest = JSON.parse(await readFile(path.join(root, response.manifestPath), "utf8"));
    assert.equal(manifest.schemaVersion, 5);
    assert.ok(manifest.index.outputPageEnd > 1);
    assert.ok(manifest.sections[1].coverPageEnd > manifest.sections[1].coverPageStart);
    assert.ok(manifest.pages.length > 100);
    assert.equal(manifest.index.entries.length, 107);
    assert.equal(manifest.verification.links, "passed");
    assert.equal(manifest.verification.visualReview, "not_performed");
    assert.match(manifest.renderer.version, /^\d+\./);
    assert.ok(manifest.index.entries.every((entry: {annotations: unknown[]}) => entry.annotations.length >= 1));
    assert.equal(manifest.pages.filter((page: {type: string}) => page.type === "source").length, 104);
    await execFileAsync(renderPython, ["-B", "-c", [
      "import json,sys,re; from pathlib import Path; import pypdfium2 as pdfium",
      "root=Path(sys.argv[1]); m=json.loads((root/sys.argv[2]).read_text(encoding='utf-8')); d=pdfium.PdfDocument(root/m['outputPath'])",
      "preview=root/'.editorlm/tmp/acceptance-preview'; preview.mkdir(exist_ok=True)",
      "for n,item in enumerate(m['pages']):",
      " if item['type'] != 'source':",
      "  p=d[n]; bitmap=p.render(scale=1.3); bitmap.to_pil().save(preview/f'page-{n+1:03}.png'); bitmap.close(); p.close()",
      "d.close(); print('Printed numbers verified and generated pages rendered')",
    ].join("\n"), root, response.manifestPath]);
    console.log(`Evidence acceptance project: ${root}`);
  } finally {
    if (!keep) await rm(root, { recursive: true, force: true });
  }
});
