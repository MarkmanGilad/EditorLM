import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import {
  defaultProjectFolders,
  getPrimaryWorkflowAction,
  getWorkflowState,
  isProjectSubjectAgreed,
} from "../src/core/projectWorkflow.js";
import {
  initializeProject,
  migrateProjectMapName,
  restoreEditorLmWorkflowDefaults,
  upgradeProjectSubjectStartGuidance,
} from "../src/project/projectInitializer.js";
import { buildSourceExtractorScript } from "../src/project/sourceExtractor.js";
import { appendAutomaticFileChange, isWorkLoggablePath } from "../src/project/workLog.js";
import { ensureCodexSidebar, type CodexHost } from "../src/integrations/codexSidebar.js";
import { collectSourceInventory } from "../src/sources/sourceDiscovery.js";
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "../src/ui/welcome.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

const execFileAsync = promisify(execFile);

test("automatic work log records artifacts but ignores source uploads and internal state", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-work-log-"));
  try {
    await mkdir(join(root, ".editorlm"), { recursive: true });
    await writeFile(join(root, ".editorlm", "WORK_LOG.md"), "# EditorLM Work Log\n", "utf8");

    assert.equal(isWorkLoggablePath("PLAN.md"), true);
    assert.equal(isWorkLoggablePath(".editorlm/knowledge/corpus/CORPUS_MAP.md"), true);
    assert.equal(isWorkLoggablePath("sources/new-paper.pdf"), false);
    assert.equal(isWorkLoggablePath(".editorlm/source-registry.json"), false);
    assert.equal(isWorkLoggablePath(".editorlm/WORK_LOG.md"), false);

    await appendAutomaticFileChange(root, ".editorlm/knowledge/corpus/CORPUS_MAP.md", "updated");
    await appendAutomaticFileChange(root, "sources/new-paper.pdf", "created");
    const log = await readFile(join(root, ".editorlm", "WORK_LOG.md"), "utf8");
    assert.match(log, /File updated/);
    assert.match(log, /CORPUS_MAP\.md/);
    assert.doesNotMatch(log, /new-paper\.pdf/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function runSourceExtractor(root: string, source: string, environment?: NodeJS.ProcessEnv): Promise<void> {
  await execFileAsync("python", [
    join(root, ".editorlm", "tools", "extract-source.py"),
    "--project-root", root,
    "--source", source,
  ], { env: environment });
}

function buildSelectablePdf(text: string): Buffer {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${text.length + 36} >>\nstream\nBT /F1 12 Tf 72 720 Td (${text}) Tj ET\nendstream\nendobj\n`,
  ];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(document, "ascii"));
    document += object;
  }
  const xrefOffset = Buffer.byteLength(document, "ascii");
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    document += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(document, "ascii");
}

async function readExtractedText(root: string, source: string): Promise<{ text: string; locations: unknown }> {
  const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
    sources: Record<string, { lastProcessed: { parsedTextPath: string; locationMapPath: string } }>;
  };
  const record = registry.sources[source].lastProcessed;
  return {
    text: await readFile(join(root, ...record.parsedTextPath.split("/")), "utf8"),
    locations: JSON.parse(await readFile(join(root, ...record.locationMapPath.split("/")), "utf8")),
  };
}

test("setup creates a compact project layout with all internal folders under .editorlm", () => {
  assert.deepEqual(defaultProjectFolders, [
    "sources",
    ".editorlm",
    ".editorlm/excluded",
    ".editorlm/knowledge/corpus",
    ".editorlm/processed",
    ".editorlm/skills/defaults",
    ".editorlm/skills/user",
    ".editorlm/state",
    ".editorlm/tools",
    ".vscode",
  ]);
});

test("project setup opens Office formats with the local Office Viewer by default", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-office-viewer-settings-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const settings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as {
      "workbench.editorAssociations": Record<string, string>;
    };
    assert.deepEqual(settings["workbench.editorAssociations"], {
      "*.md": "vscode.markdown.preview.editor",
      "*.markdown": "vscode.markdown.preview.editor",
      "*.pdf": "pdf.view",
      "*.docx": "office-viewer.docx",
      "*.xlsx": "office-viewer.xlsx",
      "*.pptx": "office-viewer.pptx",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("restoring EditorLM workflow defaults preserves sources, knowledge, and user skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-restore-defaults-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "English" });
    await writeFile(join(root, "AGENTS.md"), "# Changed workflow\n", "utf8");
    await writeFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "# Changed default skill\n", "utf8");
    await writeFile(join(root, ".editorlm", "tools", "extract-source.py"), "# Changed managed tool\n", "utf8");
    await mkdir(join(root, ".editorlm", "skills", "user", "my-method"), { recursive: true });
    await writeFile(join(root, ".editorlm", "skills", "user", "my-method", "SKILL.md"), "# My user skill\n", "utf8");
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "evidence.txt"), "Original evidence\n", "utf8");
    await writeFile(join(root, ".editorlm", "knowledge", "corpus", "GENERAL_SUMMARY.md"), "Existing summary\n", "utf8");

    await restoreEditorLmWorkflowDefaults(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Converse with the user in: Hebrew/);
    assert.match(agents, /Keep user skills in `\.editorlm\/skills\/user\//);
    assert.doesNotMatch(agents, /Changed workflow/);
    assert.match(await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8"), /# Source Processing/);
    assert.match(await readFile(join(root, ".editorlm", "tools", "extract-source.py"), "utf8"), /def extract_pdf/);
    await stat(join(root, ".editorlm", "skills", "user"));
    assert.equal(await readFile(join(root, ".editorlm", "skills", "user", "my-method", "SKILL.md"), "utf8"), "# My user skill\n");
    assert.equal(await readFile(join(root, "sources", "evidence.txt"), "utf8"), "Original evidence\n");
    assert.equal(await readFile(join(root, ".editorlm", "knowledge", "corpus", "GENERAL_SUMMARY.md"), "utf8"), "Existing summary\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 4 classifies sources without reading their contents", () => {
  const inventory = collectSourceInventory([
    "sources/cases/smith.pdf",
    "sources/notes.md",
    "sources/data.csv",
    "sources/evidence.xlsx",
      "sources/letter.rtf",
      "sources/~$evidence.docx",
      "sources/archive.zip",
      "outside-paper.docx",
      "knowledge/generated.md",
      "knowledge/misplaced-source.pdf",
      ".editorlm/excluded/not-for-this-project.pdf",
      "planning/plan.md",
      "tools/README.md",
      "AGENTS.md",
      "PROJECT_MAP.md",
      "PROJECT_SUBJECT.md",
      "PLAN.md",
      "docs/PROJECT_MAP.md",
  ]);

  assert.deepEqual(inventory.unprocessed.map((source) => source.path), [
    "sources/cases/smith.pdf",
    "sources/data.csv",
    "sources/evidence.xlsx",
    "sources/letter.rtf",
    "sources/notes.md",
  ]);
  assert.deepEqual(inventory.unsupported.map((source) => source.path), ["sources/archive.zip"]);
  assert.deepEqual(inventory.needsPlacementReview.map((source) => source.path), ["outside-paper.docx"]);
  assert.equal(inventory.excludedCount, 1);
  assert.equal(inventory.unprocessed.some((source) => source.path.includes("~$")), false);
});

test("Basic Source Processing automatically records a directly readable source locally", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-basic-processing-"));
  try {
    await writeFile(join(root, "notes.md"), "# Notes\n\nA local source.\n", "utf8");

    const result = await processBasicTextSource(root, "notes.md");

    assert.equal(result.outcome, "processed");
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { format: string; lastProcessed: { characterCount: number } }>;
    };
    assert.equal(registry.sources["notes.md"].format, "markdown");
    assert.equal(registry.sources["notes.md"].lastProcessed.characterCount, 25);
    const log = await readFile(join(root, ".editorlm", "state", "processing-log.jsonl"), "utf8");
    assert.match(log, /"outcome":"processed"/);
    assert.equal(await readFile(join(root, "notes.md"), "utf8"), "# Notes\n\nA local source.\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.1 registers HTML sources without extracting them during Basic Source Processing", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-html-registration-"));
  try {
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources", "article.html"), "<h1>Original</h1>", "utf8");

    const result = await processBasicTextSource(root, "sources/article.html");

    assert.equal(result.outcome, "processed");
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { format: string; lastProcessed: { kind: string } }>;
    };
    assert.equal(registry.sources["sources/article.html"].format, "html");
    assert.equal(registry.sources["sources/article.html"].lastProcessed.kind, "metadata-recorded");
    assert.equal(await readFile(join(root, "sources", "article.html"), "utf8"), "<h1>Original</h1>");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.1 provides an approval-gated local HTML extractor with parsed text and locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-html-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const source = "<!doctype html><html><head><title>Example evidence</title></head><body><h1>Main issue</h1><p>A <a href=\"https://example.test/source\">linked source</a> supports the point.</p><table><tr><th>Party</th><th>Position</th></tr><tr><td>Claimant</td><td>Supports</td></tr></table><script>ignored()</script></body></html>";
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "article.html"), source, "utf8");
    await processBasicTextSource(root, "sources/article.html");

    const toolPath = join(root, ".editorlm", "tools", "extract-html.py");
    await stat(toolPath);
    await execFileAsync("python", [toolPath, "--project-root", root, "--source", "sources/article.html"]);

    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, {
        lastProcessed: { kind: string; parsedTextPath: string; locationMapPath: string };
      }>;
    };
    const processed = registry.sources["sources/article.html"].lastProcessed;
    assert.equal(processed.kind, "html-extracted");
    const parsedText = await readFile(join(root, ...processed.parsedTextPath.split("/")), "utf8");
    assert.match(parsedText, /Example evidence/);
    assert.match(parsedText, /# Main issue/);
    assert.match(parsedText, /linked source/);
    assert.match(parsedText, /Party \| Position/);
    assert.doesNotMatch(parsedText, /ignored\(\)/);
    const locations = JSON.parse(await readFile(join(root, ...processed.locationMapPath.split("/")), "utf8")) as {
      sourcePath: string;
      entries: Array<{ sourceLocation: string; parsedTextLineStart: number }>;
    };
    assert.equal(locations.sourcePath, "sources/article.html");
    assert.ok(locations.entries.some((entry) => entry.sourceLocation === "h1[1]"));
    assert.ok(locations.entries.some((entry) => entry.sourceLocation === "table[1]/row[2]"));
    assert.equal(await readFile(join(root, "sources", "article.html"), "utf8"), source);
    const log = await readFile(join(root, ".editorlm", "state", "processing-log.jsonl"), "utf8");
    assert.match(log, /"operation":\s*"html-extraction"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.1 tolerates malformed local HTML without changing the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-malformed-html-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const source = "<html><body><h1>Broken heading<p>Still readable";
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "broken.htm"), source, "utf8");

    await execFileAsync("python", [
      join(root, ".editorlm", "tools", "extract-html.py"),
      "--project-root", root,
      "--source", "sources/broken.htm",
    ]);

    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { lastProcessed: { parsedTextPath: string } }>;
    };
    const parsedText = await readFile(
      join(root, ...registry.sources["sources/broken.htm"].lastProcessed.parsedTextPath.split("/")),
      "utf8",
    );
    assert.match(parsedText, /Broken heading/);
    assert.match(parsedText, /Still readable/);
    assert.equal(await readFile(join(root, "sources", "broken.htm"), "utf8"), source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.2 extracts CSV headers, rows, quoted delimiters, and locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-csv-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const source = "Name,Finding\nSmith,Supports claim\nJones,\"Contains, comma\"\n";
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "evidence.csv"), source, "utf8");

    await runSourceExtractor(root, "sources/evidence.csv");

    const extracted = await readExtractedText(root, "sources/evidence.csv");
    assert.match(extracted.text, /Name \| Finding/);
    assert.match(extracted.text, /Jones \| Contains, comma/);
    assert.match(JSON.stringify(extracted.locations), /row\[3\]/);
    assert.equal(await readFile(join(root, "sources", "evidence.csv"), "utf8"), source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.3 extracts XLSX and XLS workbook sheet, cell, and formula locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-excel-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const xlsxPath = join(root, "sources", "evidence.xlsx");
    const xlsPath = join(root, "sources", "legacy.xls");
    await execFileAsync("python", ["-c", "from openpyxl import Workbook; import sys; wb=Workbook(); ws=wb.active; ws.title='Findings'; ws.append(['Name','Value']); ws.append(['Smith',2]); ws['C2']='=B2*2'; wb.save(sys.argv[1])", xlsxPath]);
    await execFileAsync("python", ["-c", "import xlwt, sys; wb=xlwt.Workbook(); ws=wb.add_sheet('Legacy'); ws.write(0,0,'Name'); ws.write(1,0,'Jones'); wb.save(sys.argv[1])", xlsPath]);

    await runSourceExtractor(root, "sources/evidence.xlsx");
    await runSourceExtractor(root, "sources/legacy.xls");

    const xlsx = await readExtractedText(root, "sources/evidence.xlsx");
    const xls = await readExtractedText(root, "sources/legacy.xls");
    assert.match(xlsx.text, /## Sheet: Findings/);
    assert.match(xlsx.text, /Smith \| 2 \| =B2\*2/);
    assert.match(JSON.stringify(xlsx.locations), /Findings!C2/);
    assert.match(xls.text, /## Sheet: Legacy/);
    assert.match(xls.text, /Jones/);
    assert.match(JSON.stringify(xls.locations), /Legacy!A2/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.4 extracts selectable PDF text with page locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-pdf-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const source = buildSelectablePdf("Selectable PDF evidence");
    await writeFile(join(root, "sources", "evidence.pdf"), source);

    await runSourceExtractor(root, "sources/evidence.pdf");

    const extracted = await readExtractedText(root, "sources/evidence.pdf");
    assert.match(extracted.text, /Selectable PDF evidence/);
    assert.match(JSON.stringify(extracted.locations), /page\[1\]/);
    assert.deepEqual(await readFile(join(root, "sources", "evidence.pdf")), source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Basic Source Processing retains an unchanged binary source's extracted-text links", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-retain-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "evidence.pdf"), buildSelectablePdf("Retained extraction"));
    await runSourceExtractor(root, "sources/evidence.pdf");

    await processBasicTextSource(root, "sources/evidence.pdf");

    const extracted = await readExtractedText(root, "sources/evidence.pdf");
    assert.match(extracted.text, /Retained extraction/);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { lastProcessed: { kind: string; parsedTextPath?: string; locationMapPath?: string } }>;
    };
    assert.equal(registry.sources["sources/evidence.pdf"].lastProcessed.kind, "pdf-extracted");
    assert.ok(registry.sources["sources/evidence.pdf"].lastProcessed.parsedTextPath);
    assert.ok(registry.sources["sources/evidence.pdf"].lastProcessed.locationMapPath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.4 handles Hebrew PDF names in a legacy Windows console", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-hebrew-pdf-name-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    await mkdir(join(root, "sources"), { recursive: true });
    const sourcePath = "sources/יישום בינה מלאכותית.pdf";
    await writeFile(join(root, "sources", "יישום בינה מלאכותית.pdf"), buildSelectablePdf("Selectable PDF evidence"));

    await runSourceExtractor(root, sourcePath, { ...process.env, PYTHONIOENCODING: "cp1252" });

    const extracted = await readExtractedText(root, sourcePath);
    assert.match(extracted.text, /Selectable PDF evidence/);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { lastAttempt: { outcome: string } }>;
    };
    assert.equal(registry.sources[sourcePath].lastAttempt.outcome, "processed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the PDF extractor prefers the richer plain-text result when layout extraction is sparse", () => {
  const script = buildSourceExtractorScript();

  assert.match(script, /layout_text = page\.extract_text\(extraction_mode="layout"\) or ""/);
  assert.match(script, /plain_text = page\.extract_text\(\) or ""/);
  assert.match(script, /text = plain_text if len\(clean\(plain_text\)\) > len\(clean\(layout_text\)\) else layout_text/);
});

test("Stage 6.4 reports a PDF without selectable text and does not attempt OCR", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-empty-pdf-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "scan.pdf"), buildSelectablePdf(""));

    await assert.rejects(runSourceExtractor(root, "sources/scan.pdf"), /No selectable text was extracted/);

    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { lastAttempt: { outcome: string; error: string } }>;
    };
    assert.equal(registry.sources["sources/scan.pdf"].lastAttempt.outcome, "failed");
    assert.match(registry.sources["sources/scan.pdf"].lastAttempt.error, /later OCR or image-vision workflow/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.5 extracts DOCX headings, paragraphs, and table locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-docx-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const documentPath = join(root, "sources", "evidence.docx");
    await execFileAsync("python", ["-c", "from docx import Document; import sys; d=Document(); d.add_heading('Issue', level=1); d.add_paragraph('Evidence paragraph'); t=d.add_table(rows=1, cols=2); t.cell(0,0).text='Party'; t.cell(0,1).text='Position'; d.save(sys.argv[1])", documentPath]);

    await runSourceExtractor(root, "sources/evidence.docx");

    const extracted = await readExtractedText(root, "sources/evidence.docx");
    assert.match(extracted.text, /# Issue/);
    assert.match(extracted.text, /Evidence paragraph/);
    assert.match(extracted.text, /Party \| Position/);
    assert.match(JSON.stringify(extracted.locations), /table\[1\]\/row\[1\]/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.6 extracts PPTX slide text, tables, and speaker notes with locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-pptx-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const presentationPath = join(root, "sources", "evidence.pptx");
    await execFileAsync("python", ["-c", "from pptx import Presentation; from pptx.util import Inches; import sys; p=Presentation(); s=p.slides.add_slide(p.slide_layouts[6]); s.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1)).text_frame.text='Slide evidence'; table=s.shapes.add_table(1,2,Inches(1),Inches(2),Inches(4),Inches(1)).table; table.cell(0,0).text='Party'; table.cell(0,1).text='Position'; s.notes_slide.notes_text_frame.text='Speaker note'; p.save(sys.argv[1])", presentationPath]);

    await runSourceExtractor(root, "sources/evidence.pptx");

    const extracted = await readExtractedText(root, "sources/evidence.pptx");
    assert.match(extracted.text, /# Slide 1/);
    assert.match(extracted.text, /Slide evidence/);
    assert.match(extracted.text, /Party \| Position/);
    assert.match(extracted.text, /Speaker note/);
    assert.match(JSON.stringify(extracted.locations), /slide\[1\]\/notes/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.7 extracts RTF paragraphs and Unicode text without changing the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-rtf-extraction-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const source = "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\b Main issue\\b0\\par Evidence\\tab supports the claim.\\par Hebrew: \\u1488?\\u1489?\\u1490?}";
    await writeFile(join(root, "sources", "letter.rtf"), source, "utf8");

    await runSourceExtractor(root, "sources/letter.rtf");

    const extracted = await readExtractedText(root, "sources/letter.rtf");
    assert.match(extracted.text, /Main issue/);
    assert.match(extracted.text, /Evidence\s+supports the claim/);
    assert.match(extracted.text, /Hebrew: אבג/);
    assert.match(JSON.stringify(extracted.locations), /paragraph\[2\]/);
    assert.equal(await readFile(join(root, "sources", "letter.rtf"), "utf8"), source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 6.7 decodes Hebrew RTF hexadecimal escapes using its declared code page", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-hebrew-rtf-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const source = "{\\rtf1\\ansi\\ansicpg1255 Hebrew: \\'e0\\'e1\\'e2\\par Unicode: \\uc1\\u1488\\'e0}";
    await writeFile(join(root, "sources", "hebrew.rtf"), source, "ascii");

    await runSourceExtractor(root, "sources/hebrew.rtf");

    const extracted = await readExtractedText(root, "sources/hebrew.rtf");
    assert.match(extracted.text, /Hebrew: אבג/);
    assert.match(extracted.text, /Unicode: א/);
    assert.doesNotMatch(extracted.text, /à|á|â/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Basic Source Processing registers every supported source already present at initialization", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-existing-sources-"));
  try {
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources", "existing.txt"), "Existing local source", "utf8");
    await writeFile(join(root, "sources", "paper.pdf"), "%PDF-1.4\n", "utf8");
    await writeFile(join(root, "sources", "~$paper.docx"), "temporary Office file", "utf8");

    const results = await processExistingBasicTextSources(root);

    assert.deepEqual(results.map((result) => result.relativePath), ["sources/existing.txt", "sources/paper.pdf"]);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { format: string; lastProcessed: { kind: string; characterCount?: number } }>;
    };
    assert.ok(registry.sources["sources/existing.txt"]);
    assert.equal(registry.sources["sources/paper.pdf"].format, "pdf");
    assert.equal(registry.sources["sources/paper.pdf"].lastProcessed.kind, "metadata-recorded");
    assert.equal(registry.sources["sources/paper.pdf"].lastProcessed.characterCount, undefined);
    assert.equal(registry.sources["sources/~$paper.docx"], undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("opening an initialized project queues its existing directly readable sources", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /processExistingBasicTextSources\(existingRoot\.fsPath\)/);
  assert.match(extensionSource, /pathExists\(path\.join\(existingRoot\.fsPath, "AGENTS\.md"\)\)/);
  assert.match(extensionSource, /isSupportedSourcePath\(relativePath\)/);
});

test("EditorLM contributes its workflow view below the standard Explorer tree", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    activationEvents: string[];
    scripts: Record<string, string>;
    extensionDependencies: string[];
    dependencies?: Record<string, string>;
    contributes: {
      views?: Record<string, Array<{ id: string; name: string; icon?: string; type?: string }>>;
      viewsContainers?: {
        activitybar?: Array<{ id: string; title: string; icon: string }>;
      };
    };
  };

  assert.deepEqual(manifest.contributes.views?.explorer, [{
    id: "editorlm.home",
    name: "EditorLM",
    icon: "media/editorlm.svg",
    type: "webview",
    visibility: "visible",
  }]);
  assert.equal(manifest.contributes.viewsContainers?.activitybar, undefined);
  assert.ok(manifest.activationEvents.includes("onStartupFinished"));
  assert.ok(manifest.extensionDependencies.includes("openai.chatgpt"));
  assert.ok(manifest.extensionDependencies.includes("mathematic.vscode-pdf"));
  assert.ok(!manifest.extensionDependencies.includes("KunalPathak.safe-pdf-viewer"));
  assert.ok(manifest.extensionDependencies.includes("imfing.office-viewer-vscode"));
  assert.match(manifest.scripts["package:vsix"], /vsce package/);
  assert.match(manifest.scripts["package:vsix"], /--no-dependencies/);
  assert.match(manifest.scripts["package:vsix"], /release\\editorlm-/);
  assert.match(manifest.scripts["install:local"], /--install-extension/);
  assert.match(manifest.scripts["install:local"], /release\\editorlm-/);
  assert.match(manifest.scripts["install:local"], /--force/);
  assert.equal(manifest.dependencies?.["node-html-parser"], undefined);
  const vscodeIgnore = await readFile(".vscodeignore", "utf8");
  assert.doesNotMatch(vscodeIgnore, /^node_modules\/$/m);
  assert.match(vscodeIgnore, /^installer\/$/m);
  assert.match(vscodeIgnore, /^release\/$/m);
  assert.match(vscodeIgnore, /^scripts\/$/m);
  assert.match(vscodeIgnore, /^python-requirements-dev\.txt$/m);
});

test("the Windows release launcher installs the adjacent VSIX and can bootstrap VS Code", async () => {
  const launcher = await readFile("installer/Install-EditorLM.cmd", "utf8");
  const installer = await readFile("installer/Install-EditorLM.ps1", "utf8");
  const runtimeRequirements = await readFile("installer/python-requirements-runtime.txt", "utf8");
  const bundleBuilder = await readFile("scripts/build-installer.ps1", "utf8");
  const installerDefinition = await readFile("installer/EditorLM.iss", "utf8");

  assert.match(launcher, /Install-EditorLM\.ps1/);
  assert.match(installer, /editorlm-\*\.vsix/);
  assert.match(installer, /Get-Command\s+"code\.cmd"/);
  assert.match(installer, /https:\/\/update\.code\.visualstudio\.com\/latest\/win32-x64-user\/stable/);
  assert.match(installer, /--install-extension/);
  assert.match(installer, /--force/);
  assert.match(installer, /editorLmProfile = "EditorLM"/);
  assert.match(installer, /function Ensure-EditorLmProfile/);
  assert.match(installer, /function Test-EditorLmProfile/);
  assert.match(installer, /previousErrorActionPreference/);
  assert.match(installer, /ErrorActionPreference = "Continue"/);
  assert.match(installer, /--profile \$editorLmProfile --list-extensions/);
  assert.match(installer, /"--profile", \$editorLmProfile, "--new-window"/);
  assert.match(installer, /Ensure-EditorLmProfile \$codeCommand/);
  assert.match(installer, /editorLmWindowsBeforeBootstrap/);
  assert.match(installer, /editorLmBootstrapCreated/);
  assert.match(installer, /VisibleWindowsForProcessName/);
  assert.match(installer, /Close-EditorLmBootstrapWindow/);
  assert.match(installer, /Get-VsCodeWindowHandles \| Where-Object \{ \$_ -notin \$editorLmWindowsBeforeBootstrap \}/);
  assert.match(installer, /PostMessage\(\$handle, 0x0010/);
  assert.doesNotMatch(installer, /"--profile", \$editorLmProfile, "--reuse-window"/);
  assert.match(installer, /function Install-ProfileExtension/);
  assert.match(installer, /"--do-not-include-pack-dependencies"/);
  assert.match(installer, /WaitForExit\(180000\)/);
  assert.match(installer, /taskkill\.exe \/PID \$installProcess\.Id \/T \/F/);
  assert.match(installer, /openai\.chatgpt/);
  assert.match(installer, /mathematic\.vscode-pdf/);
  assert.match(installer, /imfing\.office-viewer-vscode/);
  assert.match(installer, /Required extension '\$requiredExtension' was not verified/);
  assert.match(installer, /Start-Process/);
  assert.match(installer, /pythonVersion = "3\.12\.10"/);
  assert.match(installer, /python-\$pythonVersion-amd64\.exe/);
  assert.match(installer, /LOCALAPPDATA.*EditorLM\\runtime/);
  assert.match(installer, /Get-AuthenticodeSignature/);
  assert.match(installer, /-m pip install/);
  assert.match(installer, /-m venv --copies/);
  assert.match(installer, /Scripts\\python\.exe/);
  assert.match(installer, /\[switch\]\$RuntimeOnly/);
  assert.match(installer, /\[string\]\$LogPath/);
  assert.match(installer, /Start-Transcript/);
  assert.match(installer, /Stop-Transcript/);
  assert.match(installer, /import bs4, openpyxl, pypdf, docx, pptx, xlrd/);
  assert.match(runtimeRequirements, /^beautifulsoup4==4\.13\.4$/m);
  assert.match(runtimeRequirements, /^pypdf==5\.9\.0$/m);
  assert.doesNotMatch(runtimeRequirements, /^xlwt==/m);
  assert.match(bundleBuilder, /Inno Setup 6\\ISCC\.exe/);
  assert.match(bundleBuilder, /EditorLM-Setup-\$Version\.exe/);
  assert.match(installerDefinition, /OutputBaseFilename=EditorLM-Setup-/);
  assert.match(installerDefinition, /DestDir: "\{tmp\}"; Flags: deleteafterinstall/);
  assert.doesNotMatch(installerDefinition, /Install-EditorLM\.cmd/);
  assert.match(installerDefinition, /Install-EditorLM\.ps1/);
  assert.match(installerDefinition, /python-requirements-runtime\.txt/);
  assert.match(installerDefinition, /SW_HIDE/);
  assert.match(installerDefinition, /ewWaitUntilTerminated/);
  assert.match(installerDefinition, /install-\{#Version\}\.log/);
  assert.match(installerDefinition, /Open the log now\?/);
  assert.match(installerDefinition, /npbstMarquee/);
});

test("EditorLM opens its welcome page after every window start or reload", () => {
  assert.equal(shouldShowWelcome({ workspaceOpen: false, initialized: false, accountState: "signed-out", workflowStep: "initialize-project", workflowMessage: "Open a folder." }), true);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: false, accountState: "active", workflowStep: "initialize-project", workflowMessage: "Set up." }), true);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: true, accountState: "active", workflowStep: "define-subject", workflowMessage: "Define." }), true);
  assert.ok(welcomeStartupDelayMs > 0);
});

test("the welcome page dynamically presents only the current EditorLM stage", () => {
  const signedOut = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out", workflowStep: "initialize-project", workflowMessage: "Open a folder." });
  assert.match(signedOut, /Connect your accounts/);
  assert.match(signedOut, /Codex does not expose its sign-in status to EditorLM/);
  assert.match(signedOut, /data-command="editorlm-sign-in">Sign In to EditorLM/);
  assert.doesNotMatch(signedOut, /Open or Create Project Folder/);

  const noFolder = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "active", workflowStep: "initialize-project", workflowMessage: "Open a folder." });
  assert.match(noFolder, /Choose your project folder/);
  assert.match(noFolder, /data-command="open-folder">Open or Create Project Folder/);
  assert.doesNotMatch(noFolder, /Set Up EditorLM Project/);

  const needsSetup = getWelcomeHtml({ workspaceOpen: true, initialized: false, accountState: "active", workflowStep: "initialize-project", workflowMessage: "Set up." });
  assert.match(needsSetup, /Set up this folder/);
  assert.match(needsSetup, /data-command="open-setup">Set Up EditorLM Project/);
  assert.doesNotMatch(needsSetup, /Open or Create Project Folder/);

  const choosingLanguages = getWelcomeHtml({ workspaceOpen: true, initialized: false, accountState: "active", workflowStep: "initialize-project", workflowMessage: "Set up.", setupInProgress: true });
  assert.match(choosingLanguages, /Choose project languages/);
  assert.match(choosingLanguages, /Use the EditorLM panel on the left/);
  assert.doesNotMatch(choosingLanguages, /data-command="open-setup"/);

  const defineSubject = getWelcomeHtml({ workspaceOpen: true, initialized: true, accountState: "active", workflowStep: "define-subject", workflowMessage: "In Codex, type Start Project Definition." });
  assert.match(defineSubject, /Continue your project/);
  assert.match(defineSubject, /In Codex, type Start Project Definition/);
  assert.match(defineSubject, /data-command="copy-prompt" data-text="Start Project Definition"/);
  assert.match(defineSubject, /<h1>EditorLM Help<\/h1>/);
  assert.match(defineSubject, /Complete EditorLM workflow/);
  assert.match(defineSubject, /Define the Project Subject/);
  assert.match(defineSubject, /Add source documents/);
  assert.match(defineSubject, /Assess and approve source processing/);
  assert.match(defineSubject, /Review evidence gaps/);
  assert.match(defineSubject, /Plan the document/);
  assert.match(defineSubject, /Draft with sources/);
  assert.match(defineSubject, /Verify the draft/);
  assert.match(defineSubject, /Revise and finalize/);
  assert.ok(defineSubject.indexOf("Add source documents") < defineSubject.indexOf("Define the Project Subject"));
});

test("the EditorLM panel renders the one permitted setup button", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    nextMessage: "Initialize this folder as an EditorLM project.",
    primaryAction: "open-setup",
  });
  assert.match(html, /<button class="primary" data-command="open-setup">Set Up EditorLM Project<\/button>/);
  assert.doesNotMatch(html, /Continue with Codex/);
  assert.ok(html.indexOf("Select Set Up EditorLM Project") < html.indexOf("Set Up EditorLM Project</button>"));
});

test("the EditorLM panel asks for a folder before offering project setup", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "active",
    nextMessage: "Open or create a project folder to continue.",
    primaryAction: "open-folder",
  });
  assert.match(html, /Open or create a project folder to continue/);
  assert.match(html, /data-command="open-folder">Open or Create Project Folder/);
  assert.doesNotMatch(html, /Set Up EditorLM Project/);
});

test("an unconfigured hosted account does not leak a boolean into the panel", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "unconfigured",
    nextMessage: "Initialize this folder as an EditorLM project.",
    primaryAction: "open-setup",
  });

  assert.match(html, /EditorLM account service is not configured/);
  assert.doesNotMatch(html, /Set Up EditorLM Project/);
  assert.doesNotMatch(html, />false</);
});

test("the extension manifest provisions only public EditorLM account configuration", () => {
  const manifest = require("../../package.json");
  const properties = manifest.contributes.configuration.properties;

  assert.equal(properties["editorlm.supabaseUrl"].default, "https://kggaqypblwbpttlovtns.supabase.co");
  assert.equal(properties["editorlm.supabasePublishableKey"].default, "sb_publishable_Cyqd-_h8l7EinwrpbpiTLw_-nSh8OTW");
  assert.match(properties["editorlm.supabasePublishableKey"].default, /^sb_publishable_/);
  assert.doesNotMatch(JSON.stringify(manifest), /service_role|sb_secret_/);
});

test("the initialized EditorLM panel offers workflow-default restoration", () => {
  const html = getEditorLmPanelHtml({ initialized: true, nextMessage: "Continue" });

  assert.match(html, /EditorLM Settings/);
  assert.match(html, /Restore EditorLM Workflow Defaults/);
  assert.match(html, /data-command="restore-workflow-defaults"/);
});

test("the EditorLM panel distinguishes an account-status failure from a pending invitation", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    nextMessage: "Set up after sign-in.",
    accountState: "unavailable",
    accountStatusError: "EditorLM could not verify account status (404: missing function).",
  });

  assert.match(html, /EditorLM could not verify your account status/);
  assert.match(html, /404: missing function/);
  assert.match(html, /Sign In Again to EditorLM/);
  assert.doesNotMatch(html, /waiting for a beta invitation/);
});

test("the EditorLM panel offers English and Hebrew setup buttons", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    nextMessage: "Choose languages.",
    setupLanguages: { conversation: "English", artifact: "Hebrew" },
  });
  assert.match(html, /Conversation language/);
  assert.match(html, /Artifact language/);
  assert.match(html, /data-command="set-conversation" data-language="English"/);
  assert.match(html, /data-command="set-artifact" data-language="Hebrew"/);
  assert.match(html, /data-command="create-project">Create EditorLM Project/);
});

test("the EditorLM panel tells the user the exact Codex prompt for the Project Subject", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    nextMessage: "Start the Project Subject in Codex before processing sources.",
    codexPrompt: "Start Project Definition",
  });
  assert.match(html, /In the Codex chat, type:/);
  assert.match(html, /<code>Start Project Definition<\/code>/);
  assert.match(html, /aria-label="Copy Start Project Definition"/);
  assert.match(html, /data-command="copy-prompt"/);
  assert.doesNotMatch(html, /Start Project Definition before processing sources/);
  assert.doesNotMatch(html, /Define Project Subject with Codex<\/button>/);
});

test("the EditorLM panel shows source status and a persistent placement warning", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    nextMessage: "Add sources.",
    sourceInventory: collectSourceInventory([
      "sources/cases/smith.pdf",
      "sources/archive.zip",
      "incoming/other-paper.docx",
    ]),
  });

  assert.match(html, /1 detected source/);
  assert.match(html, /1 unsupported file/);
  assert.doesNotMatch(html, /detected source in <code>sources\/<\/code> ·/);
  assert.match(html, /1 detected source in <code>sources<\/code><br>1 unsupported file/);
  assert.match(html, /Possible source outside <code>sources<\/code>/);
  assert.match(html, /incoming\/other-paper\.docx/);
});

test("the EditorLM panel distinguishes automatic local preparation from AI processing", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    nextMessage: "Add sources.",
    sourceInventory: collectSourceInventory(["sources/notes.md", "sources/paper.pdf"]),
    basicProcessing: { locallyPrepared: 1, failed: 0, awaitingAi: 1 },
  });

  assert.match(html, /1 locally registered source/);
  assert.match(html, /1 source awaiting local registration/);
  assert.doesNotMatch(html, /Process Sources/);
});

test("the welcome command does not call an unsupported VS Code close-welcome command", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.doesNotMatch(extensionSource, /workbench\.action\.closeWelcomePage/);
  assert.match(extensionSource, /createWebviewPanel/);
  assert.match(extensionSource, /executeCommand\("workbench\.action\.openView", "editorlm\.home"\)/);
  assert.match(extensionSource, /view\.show\(true\)/);
  assert.match(extensionSource, /refreshWelcomePanel\(accountService\)/);
});

test("EditorLM suppresses VS Code's built-in Welcome page by default", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
  };

  assert.match(extensionSource, /suppressMicrosoftWelcome\(\)/);
  assert.match(extensionSource, /workbench\.update\("startupEditor", "none", vscode\.ConfigurationTarget\.Global\)/);
  assert.match(extensionSource, /closeMicrosoftWelcomeTabs/);
  assert.match(extensionSource, /vscode_getting_started/);
  assert.match(extensionSource, /TabInputWebview/);
  assert.equal(manifest.contributes.configuration.properties["editorlm.suppressMicrosoftWelcome"].default, true);
});

test("the welcome folder action explicitly reuses the current VS Code window", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /executeCommand\("vscode\.openFolder", undefined, false\)/);
});

test("an initialized project collects and registers sources before Project Subject work", () => {
  assert.equal(getWorkflowState({ initialized: true }).nextStep, "add-sources");
  assert.match(getWorkflowState({ initialized: true }).message, /register supported files locally/);
  assert.match(getWorkflowState({ initialized: true }).message, /misplaced sources/);
  assert.equal(getWorkflowState({ initialized: true, sourcesPresent: true }).nextStep, "define-subject");
  assert.match(getWorkflowState({ initialized: true, sourcesPresent: true }).message, /Start Project Definition/);
  assert.match(getWorkflowState({ initialized: false }).message, /Set Up EditorLM Project/);
  assert.doesNotMatch(getWorkflowState({ initialized: false }).message, /Start EditorLM Project/);
  assert.equal(getPrimaryWorkflowAction({ initialized: false })?.command, "editorlm.openSetup");
  assert.equal(getPrimaryWorkflowAction({ initialized: true }), undefined);
});

test("an agreed Project Subject advances the workflow to agent-led source assessment", () => {
  const workflow = getWorkflowState({ initialized: true, sourcesPresent: true, projectSubject: "agreed" });
  assert.equal(workflow.nextStep, "assess-processing");
  assert.match(workflow.message, /Assess Source Processing/);
  assert.equal(isProjectSubjectAgreed("---\neditorlm_project_subject: agreed\n---\n# Subject"), true);
  assert.equal(isProjectSubjectAgreed("# Subject\nThe parties agreed on a schedule."), false);
  assert.equal(isProjectSubjectAgreed("# Draft\n\neditorlm_project_subject: agreed"), false);
});

test("Stage 3 reveals the existing sources folder without adding an upload feature", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /revealSourcesFolderIfNeeded/);
  assert.match(extensionSource, /executeCommand\("revealInExplorer"/);
  assert.doesNotMatch(extensionSource, /workspace\.fs\.writeFile|copyFile|fs\.rename/);
});

test("initialization creates the approved local project shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "English" });

    await Promise.all(
      defaultProjectFolders.map((folder) => stat(join(root, folder))),
    );

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Converse with the user in: Hebrew/);
    assert.match(agents, /editorlm-response-language: v1/);
    assert.match(agents, /חובה לכתוב כל תשובה למשתמש בעברית/);
    assert.match(agents, /Create or substantially rewrite project artifacts in: English/);
    assert.match(agents, /\.editorlm\/excluded\/.*outside the corpus/s);
    assert.match(agents, /Start Project Definition/);
    assert.match(agents, /\.editorlm\/skills\/defaults\/project-context\/SKILL\.md/);
    assert.match(agents, /follow `\.editorlm\/skills\/defaults\/project-context\/SKILL\.md`/);
    assert.match(agents, /Do not start source processing until the user approves/);
    assert.match(agents, /At the end of every response, state one clear next action/);
    assert.match(agents, /editorlm-canonical-status: v1/);
    assert.match(agents, /do not tell the user to run Source Processing again/);
    assert.match(agents, /editorlm-agent-workflow: v6/);
    assert.ok(agents.indexOf("**Add sources:**") < agents.indexOf("**Project definition:**"));
    assert.match(agents, /Review Evidence Gaps/);
    assert.match(agents, /Before proposing `PLAN\.md`/);
    assert.match(agents, /EditorLM-managed scripts under `\.editorlm\/tools\/`/);

    const projectMap = await readFile(join(root, ".editorlm", "PROJECT_MAP.md"), "utf8");
    assert.match(projectMap, /# Project Map/);
    assert.match(projectMap, /\[Excluded documents\]\(excluded\/\)/);
    assert.match(projectMap, /editorlm_project_subject: agreed/);
    assert.match(projectMap, /\[Default EditorLM skills\]\(skills\/defaults\/\)/);
    assert.match(projectMap, /\[User skills\]\(skills\/user\/\)/);
    assert.match(agents, /Read `\.editorlm\/PROJECT_MAP\.md`/);
    await assert.rejects(stat(join(root, "PROJECT_MAP.md")));

    const skill = await readFile(join(root, ".editorlm", "skills", "defaults", "project-context", "SKILL.md"), "utf8");
    assert.match(skill, /Converse with the user in Hebrew/);
    assert.match(skill, /חובה לכתוב כל תשובה למשתמש בעברית/);
    assert.match(skill, /Start Project Definition/);
    assert.match(skill, /What are you writing, and how should these sources support it\?/);
    assert.match(skill, /Confirm that supported sources are registered/);
    assert.match(skill, /Do not turn this step into planning, outlining, or a long questionnaire/);
    assert.match(skill, /Do not create `PROJECT_SUBJECT\.md` yet/);
    assert.match(skill, /editorlm_project_subject: agreed/);
    const processingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assert.match(processingSkill, /# Source Processing/);
    assert.match(processingSkill, /Review Evidence Gaps/);
    assert.match(processingSkill, /smallest useful scope/);
    assert.match(processingSkill, /Do not install packages/);
    assert.match(processingSkill, /one-to-three-sentence corpus overview entry/);
    assert.match(processingSkill, /assess the complete registered corpus/i);
    assert.match(processingSkill, /Do not include or exclude a source merely because of its format/);
    assert.match(processingSkill, /include unclear filenames so they can be read/);
    assert.match(processingSkill, /HTML\/HTM, RTF, CSV/);
    assert.match(processingSkill, /parsed text, not an original binary file/);
    assert.match(processingSkill, /completion marker/);
    assert.match(processingSkill, /long or dense text/);
    assert.doesNotMatch(processingSkill, /Stage\s+\d/);
    assert.doesNotMatch(processingSkill, /unsupported formats such as HTML or RTF/);
    const embeddingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "embedding", "SKILL.md"), "utf8");
    assert.match(embeddingSkill, /Do not embed a corpus automatically/);
    const evidenceReviewSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "evidence-review", "SKILL.md"), "utf8");
    assert.match(evidenceReviewSkill, /Review Evidence Gaps/);
    const toolsReadme = await readFile(join(root, ".editorlm", "tools", "README.md"), "utf8");
    assert.match(toolsReadme, /Markdown and plain-text processing does not need a command/);
    assert.match(toolsReadme, /editorlm-managed-tools: v1/);
    assert.match(toolsReadme, /extract-html\.py/);
    assert.match(toolsReadme, /editorlm-html-extractor: v1/);
    assert.match(toolsReadme, /editorlm-local-source-extractor: v1/);
    assert.match(toolsReadme, /extract-source\.py/);
    assert.match(toolsReadme, /HTML\/HTM, RTF, CSV/);
    assert.doesNotMatch(toolsReadme, /Stage\s+\d/);
    const htmlExtractor = await readFile(join(root, ".editorlm", "tools", "extract-html.py"), "utf8");
    assert.match(htmlExtractor, /BeautifulSoup/);
    assert.match(htmlExtractor, /html-extraction/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project leaves its navigation map in place pending an explicit migration", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "PROJECT_MAP.md"), "# Existing map\n", "utf8");
    await migrateProjectMapName(root);

    assert.equal(await readFile(join(root, "PROJECT_MAP.md"), "utf8"), "# Existing map\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project map receives an explicit user-skills link without replacing its content", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const mapPath = join(root, ".editorlm", "PROJECT_MAP.md");
    await writeFile(mapPath, "# Existing map\n\nKeep this text.\n", "utf8");

    await upgradeProjectSubjectStartGuidance(root);

    const map = await readFile(mapPath, "utf8");
    assert.match(map, /Keep this text/);
    assert.match(map, /editorlm-user-skills-map: v1/);
    assert.match(map, /\[User skills\]\(skills\/user\/\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project receives the clarified Project Subject start rule without replacing its instructions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "# User instructions\n\nKeep this text.\n", "utf8");
    await mkdir(join(root, ".editorlm", "skills", "defaults", "source-processing"), { recursive: true });
    await writeFile(
      join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"),
      "# Source Processing\n\nRTF remains unsupported.\n\n<!-- editorlm-stage6-extraction: v1 -->\n## Stage 6 local format extraction\n",
      "utf8",
    );
    await mkdir(join(root, ".editorlm", "tools"), { recursive: true });
    await writeFile(
      join(root, ".editorlm", "tools", "README.md"),
      "# Tools\n\n<!-- editorlm-stage6-extractor: v1 -->\n### Stage 6 source extraction\n",
      "utf8",
    );
    await upgradeProjectSubjectStartGuidance(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Keep this text/);
    assert.match(agents, /Do not start source processing until the user approves/);
    assert.match(agents, /At the end of every response, state one clear next action/);
    assert.match(agents, /editorlm-agent-workflow: v6/);
    assert.match(agents, /editorlm-managed-tools: v1/);
    const processingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assert.match(processingSkill, /Wait for explicit approval/);
    assert.match(processingSkill, /completion marker/);
    assert.doesNotMatch(processingSkill, /RTF remains unsupported/);
    assert.doesNotMatch(processingSkill, /Stage\s+\d/);
    assert.doesNotMatch(processingSkill, /unsupported formats such as HTML or RTF/);
    await stat(join(root, ".editorlm", "tools", "extract-html.py"));
    await stat(join(root, ".editorlm", "tools", "extract-source.py"));
    const toolsReadme = await readFile(join(root, ".editorlm", "tools", "README.md"), "utf8");
    assert.match(toolsReadme, /editorlm-local-source-extractor: v1/);
    assert.match(toolsReadme, /Managed-tool update rule/);
    assert.doesNotMatch(toolsReadme, /Stage\s+\d/);
    assert.match(toolsReadme, /editorlm-html-extractor: v1/);
    assert.match(toolsReadme, /LOCALAPPDATA\\EditorLM\\runtime\\python-3\.12\.10\\Scripts\\python\.exe" \.editorlm\/tools\/extract-html\.py --source/);
    assert.match(toolsReadme, /LOCALAPPDATA\\EditorLM\\runtime\\python-3\.12\.10\\Scripts\\python\.exe" \.editorlm\/tools\/extract-source\.py --source/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project upgrades its work-log rule without losing log entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await mkdir(join(root, ".editorlm", "skills", "defaults", "source-processing"), { recursive: true });
    await writeFile(
      join(root, "AGENTS.md"),
      "# User instructions\n\n<!-- editorlm-work-log: v1 -->\n## Work log\n\nRead `.editorlm/WORK_LOG.md` when resuming project work. After every meaningful completed step, append one short entry.\n",
      "utf8",
    );
    await writeFile(
      join(root, ".editorlm", "WORK_LOG.md"),
      "# EditorLM Work Log\n\nShort handoff record for Codex and the user. Add one entry after each meaningful completed step; do not log ordinary chat turns.\n\n### Earlier work\n\n- Done: Kept.\n",
      "utf8",
    );
    await writeFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "# Source Processing\n", "utf8");

    await upgradeProjectSubjectStartGuidance(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    const log = await readFile(join(root, ".editorlm", "WORK_LOG.md"), "utf8");
    assert.match(agents, /editorlm-work-log: v2/);
    assert.match(agents, /Whenever you create or update any project file/);
    assert.doesNotMatch(agents, /After every meaningful completed step/);
    assert.match(log, /whenever Codex creates or updates a project file/);
    assert.match(log, /Done: Kept\./);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project refreshes the EditorLM-managed source extractor", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const extractorPath = join(root, ".editorlm", "tools", "extract-source.py");
    await writeFile(extractorPath, "# old generated extractor\n", "utf8");

    await upgradeProjectSubjectStartGuidance(root);

    const extractor = await readFile(extractorPath, "utf8");
    assert.match(extractor, /plain_text = page\.extract_text\(\) or ""/);
    assert.doesNotMatch(extractor, /old generated extractor/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing Hebrew project receives the mandatory Hebrew-response directive", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await mkdir(join(root, ".editorlm", "skills", "defaults", "source-processing"), { recursive: true });
    await writeFile(
      join(root, "AGENTS.md"),
      "# User instructions\n\n- Converse with the user in: Hebrew\n",
      "utf8",
    );
    await writeFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "# Source Processing\n", "utf8");

    await upgradeProjectSubjectStartGuidance(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    const skill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assert.match(agents, /חובה לכתוב כל תשובה למשתמש בעברית/);
    assert.match(skill, /חובה לכתוב כל תשובה למשתמש בעברית/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an installed Codex extension is activated and its sidebar opened", async () => {
  const calls: string[] = [];
  const host: CodexHost = {
    findExtension: () => ({ activate: async () => { calls.push("activate"); } }),
    installExtension: async () => { calls.push("install"); },
    openSidebar: async () => { calls.push("open"); },
  };

  assert.equal(await ensureCodexSidebar(host), "opened");
  assert.deepEqual(calls, ["activate", "open"]);
});

test("a missing Codex extension is installed before opening its sidebar", async () => {
  const calls: string[] = [];
  let installed = false;
  const host: CodexHost = {
    findExtension: () =>
      installed ? { activate: async () => { calls.push("activate"); } } : undefined,
    installExtension: async () => {
      calls.push("install");
      installed = true;
    },
    openSidebar: async () => { calls.push("open"); },
  };

  assert.equal(await ensureCodexSidebar(host), "installed-and-opened");
  assert.deepEqual(calls, ["install", "activate", "open"]);
});
