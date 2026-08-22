import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import {
  defaultProjectFolders,
  getPrimaryInitializationAction,
} from "../src/core/projectWorkflow.js";
import {
  initializeProject,
  migrateProjectMapName,
  restoreEditorLmWorkflowDefaults,
  upgradeProjectSubjectStartGuidance,
} from "../src/project/projectInitializer.js";
import { buildSourceExtractorScript } from "../src/project/sourceExtractor.js";
import { ensureCodexSidebar, type CodexHost } from "../src/integrations/codexSidebar.js";
import { collectSourceInventory } from "../src/sources/sourceDiscovery.js";
import {
  processBasicSourcePath,
  processBasicTextSource,
  processExistingBasicTextSources,
  removeBasicSourcePath,
} from "../src/sources/basicProcessing.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "../src/ui/welcome.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

const execFileAsync = promisify(execFile);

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

test("project setup preserves existing gitignore rules and excludes EditorLM local state", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-gitignore-"));
  try {
    await writeFile(join(root, ".gitignore"), "node_modules/\n", "utf8");
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const ignore = await readFile(join(root, ".gitignore"), "utf8");
    assert.match(ignore, /^node_modules\/$/m);
    assert.equal(ignore.match(/^\.editorlm\/$/gm)?.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("every project-initialization entry point enforces the active account gate", async () => {
  const extension = await readFile("src/extension.ts", "utf8");
  const initializer = extension.slice(extension.indexOf("async function initializeActiveProject("), extension.indexOf("function isSetupLanguage"));
  assert.match(initializer, /await accountService\.state\(\)/);
  assert.match(initializer, /accountState !== "active"/);
  assert.match(initializer, /return;/);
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
    "sources/code/analyze.py",
    "sources/code/client.js",
    "sources/code/service.cs",
    "sources/config/settings.yaml",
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
    "sources/code/analyze.py",
    "sources/code/client.js",
    "sources/code/service.cs",
    "sources/config/settings.yaml",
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

test("Basic Source Processing validates and registers code and configuration files as readable text", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-code-processing-"));
  try {
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources", "analysis.py"), "def answer():\n    return 42\n", "utf8");
    await writeFile(join(root, "sources", "settings.json"), "{\"language\":\"en\"}\n", "utf8");

    const results = await processExistingBasicTextSources(root);
    assert.deepEqual(results.map((result) => result.relativePath), ["sources/analysis.py", "sources/settings.json"]);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { format: string; lastProcessed: { kind: string; characterCount?: number; lineCount?: number } }>;
    };
    assert.equal(registry.sources["sources/analysis.py"].format, "code");
    assert.equal(registry.sources["sources/analysis.py"].lastProcessed.kind, "text-validated");
    assert.equal(registry.sources["sources/analysis.py"].lastProcessed.lineCount, 3);
    assert.equal(registry.sources["sources/settings.json"].format, "structured-text");
    assert.equal(registry.sources["sources/settings.json"].lastProcessed.characterCount, 18);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Basic Source Processing automatically records a directly readable source locally", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-basic-processing-"));
  try {
    await writeFile(join(root, "notes.md"), "# Notes\n\nA local source.\n", "utf8");

    const result = await processBasicTextSource(root, "notes.md");

    assert.equal(result.outcome, "processed");
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, {
        format: string;
        lastProcessed: { characterCount: number; lineCount: number; estimatedTokenCount: number };
      }>;
    };
    assert.equal(registry.sources["notes.md"].format, "markdown");
    assert.equal(registry.sources["notes.md"].lastProcessed.characterCount, 25);
    assert.equal(registry.sources["notes.md"].lastProcessed.lineCount, 4);
    assert.equal(registry.sources["notes.md"].lastProcessed.estimatedTokenCount, 7);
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
        lastProcessed: {
          kind: string;
          characterCount: number;
          lineCount: number;
          estimatedTokenCount: number;
          structuralUnitCount: number;
          parsedTextPath: string;
          locationMapPath: string;
        };
      }>;
    };
    const processed = registry.sources["sources/article.html"].lastProcessed;
    assert.equal(processed.kind, "html-extracted");
    const parsedText = await readFile(join(root, ...processed.parsedTextPath.split("/")), "utf8");
    const canonicalText = parsedText.replace(/\r\n/g, "\n");
    assert.equal(processed.characterCount, canonicalText.length);
    assert.equal(processed.lineCount, canonicalText.trimEnd().split("\n").length);
    assert.equal(processed.estimatedTokenCount, Math.ceil(canonicalText.length / 4));
    assert.ok(processed.structuralUnitCount >= 3);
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
      sources: Record<string, {
        lastProcessed: {
          kind: string;
          characterCount: number;
          lineCount: number;
          estimatedTokenCount: number;
          structuralUnitCount: number;
          parsedTextPath?: string;
          locationMapPath?: string;
        };
      }>;
    };
    assert.equal(registry.sources["sources/evidence.pdf"].lastProcessed.kind, "pdf-extracted");
    const canonicalText = extracted.text.replace(/\r\n/g, "\n");
    assert.equal(registry.sources["sources/evidence.pdf"].lastProcessed.characterCount, canonicalText.length);
    assert.equal(registry.sources["sources/evidence.pdf"].lastProcessed.estimatedTokenCount, Math.ceil(canonicalText.length / 4));
    assert.equal(registry.sources["sources/evidence.pdf"].lastProcessed.structuralUnitCount, 1);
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

test("source reconciliation registers moved folders, refreshes changes, and removes missing records", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-source-reconciliation-"));
  try {
    const incoming = join(root, "incoming");
    const sources = join(root, "sources");
    await mkdir(join(incoming, "nested"), { recursive: true });
    await mkdir(sources);
    await writeFile(join(incoming, "nested", "paper.pdf"), "%PDF-1.4\nfirst", "utf8");
    await writeFile(join(incoming, "nested", "notes.txt"), "Initial notes", "utf8");

    await rename(join(incoming, "nested"), join(sources, "research"));
    await processBasicSourcePath(root, "sources/research");

    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    let registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, { lastProcessed: { sourceSizeBytes: number } }>;
    };
    assert.deepEqual(Object.keys(registry.sources).sort(), [
      "sources/research/notes.txt",
      "sources/research/paper.pdf",
    ]);

    await writeFile(join(sources, "research", "paper.pdf"), "%PDF-1.4\nupdated and larger", "utf8");
    await processBasicSourcePath(root, "sources/research/paper.pdf");
    registry = JSON.parse(await readFile(registryPath, "utf8"));
    assert.equal(
      registry.sources["sources/research/paper.pdf"].lastProcessed.sourceSizeBytes,
      Buffer.byteLength("%PDF-1.4\nupdated and larger"),
    );

    await rm(join(sources, "research", "notes.txt"));
    await removeBasicSourcePath(root, "sources/research/notes.txt");
    registry = JSON.parse(await readFile(registryPath, "utf8"));
    assert.deepEqual(Object.keys(registry.sources), ["sources/research/paper.pdf"]);

    await rename(join(sources, "research"), join(root, "moved-out"));
    await removeBasicSourcePath(root, "sources/research");
    registry = JSON.parse(await readFile(registryPath, "utf8"));
    assert.deepEqual(Object.keys(registry.sources), []);
    const log = await readFile(join(root, ".editorlm", "state", "processing-log.jsonl"), "utf8");
    assert.equal((log.match(/"outcome":"removed"/g) ?? []).length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("opening an initialized project queues its existing directly readable sources", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /processExistingBasicTextSources\(existingRoot\.fsPath\)/);
  assert.match(extensionSource, /pathExists\(path\.join\(existingRoot\.fsPath, "AGENTS\.md"\)\)/);
  assert.match(extensionSource, /sourceWatcher\.onDidCreate\(\(uri\) =>/);
  assert.match(extensionSource, /sourceWatcher\.onDidChange\(\(uri\) =>/);
  assert.match(extensionSource, /sourceWatcher\.onDidDelete\(\(uri\) =>/);
  assert.match(extensionSource, /scheduleSourceReconciliation\(uri, "upsert", provider, sourceReconciliation\)/);
  assert.match(extensionSource, /scheduleSourceReconciliation\(uri, "remove", provider, sourceReconciliation\)/);
  assert.match(extensionSource, /relativePath === "sources" \|\| relativePath\.startsWith\("sources\/"\)/);
  assert.match(extensionSource, /state\.run = state\.run/);
  assert.match(extensionSource, /processBasicSourcePath\(root\.fsPath, relativePath\)/);
  assert.match(extensionSource, /removeBasicSourcePath\(root\.fsPath, relativePath\)/);
});

test("EditorLM contributes its setup and registration-status view below the standard Explorer tree", async () => {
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
  assert.match(installer, /editorLmBootstrapHandles/);
  assert.match(installer, /editorLmBootstrapCreated/);
  assert.match(installer, /WindowsForProcessName/);
  assert.match(installer, /ShowWindowAsync/);
  assert.match(installer, /StartContinuousHide/);
  assert.match(installer, /HiddenWindowHandles/);
  assert.match(installer, /StopContinuousHide/);
  assert.match(installer, /while \(\[DateTime\]::UtcNow -lt \$profileDeadline\)/);
  assert.match(installer, /while \(\[DateTime\]::UtcNow -lt \$closeDeadline\)/);
  assert.doesNotMatch(installer, /for \(\$attempt = 0; \$attempt -lt 40; \$attempt\+\+\) \{\s*Start-Sleep -Milliseconds 50/);
  assert.match(installer, /Close-EditorLmBootstrapWindow/);
  assert.match(installer, /Get-VsCodeWindowHandles \| Where-Object \{ \$_ -notin \$editorLmWindowsBeforeBootstrap \}/);
  assert.match(installer, /PostMessage\(\$handle, 0x0010/);
  assert.match(installer, /finally \{\s*Close-EditorLmBootstrapWindow/);
  assert.match(installer, /"--profile", \$editorLmProfile, "--new-window" -WindowStyle Hidden/);
  assert.doesNotMatch(installer, /"--profile", \$editorLmProfile, "--reuse-window"/);
  assert.match(installer, /function Install-ProfileExtension/);
  assert.match(installer, /\[switch\]\$Force/);
  assert.match(installer, /if \(\$Force\) \{\s*\$installArguments \+= "--force"/);
  assert.match(installer, /Install-ProfileExtension \$codeCommand \$dependency\.Id \$dependency\.Name\s*\r?\n/);
  assert.doesNotMatch(installer, /Install-ProfileExtension \$codeCommand \$dependency\.Id \$dependency\.Name -Force/);
  assert.match(installer, /Install-ProfileExtension \$codeCommand \$vsixFiles\[0\]\.FullName .* -Force/);
  assert.match(installer, /function Start-VsCodeCliProcess/);
  assert.match(installer, /System\.Diagnostics\.ProcessStartInfo/);
  assert.match(installer, /FileName = \$env:ComSpec/);
  assert.match(installer, /UseShellExecute = \$false/);
  assert.doesNotMatch(installer, /Start-Process -FilePath \$CodeCommand -ArgumentList @\(/);
  assert.match(installer, /"--do-not-include-pack-dependencies"/);
  assert.match(installer, /WaitForExit\(180000\)/);
  assert.match(installer, /\$installProcess\.WaitForExit\(\)/);
  assert.match(installer, /\$installExitCode = \$installProcess\.ExitCode/);
  assert.match(installer, /\$installProcess\.Dispose\(\)/);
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
  assert.match(installerDefinition, /CreateInputOptionPage/);
  assert.match(installerDefinition, /UsageConsentPage\.Values\[0\]/);
  assert.match(installerDefinition, /UsageConsentPage\.Values\[1\]/);
  assert.match(installerDefinition, /chatGptAccountAccepted/);
  assert.match(installerDefinition, /editorLmTokenCostsAccepted/);
  assert.match(installerDefinition, /codexToolsAccepted/);
  assert.match(installerDefinition, /allows its five local Codex tools/);
  assert.match(installerDefinition, /VS Code may open and close more than once/);
  assert.match(installerDefinition, /Wait until setup finishes and the final EditorLM window opens/);
  assert.match(installerDefinition, /VS Code may open and close; wait for the final EditorLM window/);
  assert.match(installerDefinition, /usage-consent\.json/);
  assert.match(installerDefinition, /function InitializeSetup\(\): Boolean;/);
  assert.match(installerDefinition, /if WizardSilent then/);
  assert.match(installerDefinition, /Silent installation is not supported because EditorLM requires two usage acknowledgements/);
  assert.match(installerDefinition, /Result := False;/);
});

test("EditorLM opens its welcome page only until the project is initialized", () => {
  assert.equal(shouldShowWelcome({ workspaceOpen: false, initialized: false, accountState: "signed-out" }), true);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: false, accountState: "active" }), true);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: true, accountState: "active" }), false);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: true, accountState: "active", usageConsentAccepted: false }), true);
  assert.ok(welcomeStartupDelayMs > 0);
});

test("the welcome page handles setup without explaining the later workflow", () => {
  const needsConsent = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out", usageConsentAccepted: false });
  assert.match(needsConsent, /Codex uses my ChatGPT account/);
  assert.match(needsConsent, /Embeddings and semantic search consume EditorLM tokens/);
  assert.match(needsConsent, /data-command="accept-usage-consent" disabled/);
  assert.doesNotMatch(needsConsent, /Sign In to EditorLM/);

  const signedOut = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out" });
  assert.match(signedOut, /Connect your EditorLM account/);
  assert.match(signedOut, /data-command="editorlm-sign-in">Sign In to EditorLM/);
  assert.doesNotMatch(signedOut, /Open or Create Project Folder/);

  const noFolder = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "active" });
  assert.match(noFolder, /Choose your project folder/);
  assert.match(noFolder, /data-command="open-folder">Open or Create Project Folder/);
  assert.doesNotMatch(noFolder, /Set Up EditorLM Project/);

  const needsSetup = getWelcomeHtml({ workspaceOpen: true, initialized: false, accountState: "active" });
  assert.match(needsSetup, /Set up this folder/);
  assert.match(needsSetup, /data-command="open-setup">Set Up EditorLM Project/);
  assert.doesNotMatch(needsSetup, /Open or Create Project Folder/);

  const choosingLanguages = getWelcomeHtml({ workspaceOpen: true, initialized: false, accountState: "active", setupInProgress: true });
  assert.match(choosingLanguages, /Choose project languages/);
  assert.match(choosingLanguages, /Use the EditorLM panel on the left/);
  assert.doesNotMatch(choosingLanguages, /data-command="open-setup"/);

  const initialized = getWelcomeHtml({ workspaceOpen: true, initialized: true, accountState: "active" });
  assert.match(initialized, /Ask the agent how to continue/);
  assert.doesNotMatch(initialized, /Complete EditorLM workflow/);
  assert.doesNotMatch(initialized, /Start Project Definition|Assess Source Processing|Review Evidence Gaps/);
});

test("the EditorLM panel renders the one permitted setup button", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    primaryAction: "open-setup",
  });
  assert.match(html, /<button class="primary" data-command="open-setup">Set Up EditorLM Project<\/button>/);
  assert.doesNotMatch(html, /Ask the agent how to continue/);
});

test("the EditorLM panel sends missing installer consent back to the setup page", () => {
  const html = getEditorLmPanelHtml({ initialized: false, usageConsentAccepted: false });
  assert.match(html, /data-command="open-welcome">Review Usage Terms/);
  assert.doesNotMatch(html, /Set Up EditorLM Project|Ask the agent how to continue/);
});

test("the EditorLM panel asks for a folder before offering project setup", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "active",
    primaryAction: "open-folder",
  });
  assert.match(html, /data-command="open-folder">Open or Create Project Folder/);
  assert.doesNotMatch(html, /Set Up EditorLM Project/);
});

test("an unconfigured hosted account does not leak a boolean into the panel", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "unconfigured",
    primaryAction: "open-setup",
    setupLanguages: { conversation: "English", artifact: "English" },
  });

  assert.match(html, /EditorLM account service is not configured/);
  assert.doesNotMatch(html, /Set Up EditorLM Project/);
  assert.doesNotMatch(html, /Create EditorLM Project/);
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

test("the initialized EditorLM panel delegates all workflow guidance to the agent", () => {
  const html = getEditorLmPanelHtml({ initialized: true });

  assert.match(html, /class="agent-direction"/);
  assert.match(html, /Ask the agent how to continue/);
  assert.match(html, /font-size:\s*2[4-9]px/);
  assert.match(html, /background:\s*var\(--vscode-button-background\)/);
  assert.doesNotMatch(html, /Restore EditorLM Workflow Defaults/);
  assert.doesNotMatch(html, /Start Project Definition|Assess Source Processing|Review Evidence Gaps/);
});

test("the EditorLM panel distinguishes an account-status failure from a pending invitation", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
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
    setupLanguages: { conversation: "English", artifact: "Hebrew" },
  });
  assert.match(html, /Conversation language/);
  assert.match(html, /Artifact language/);
  assert.match(html, /data-command="set-conversation" data-language="English"/);
  assert.match(html, /data-command="set-artifact" data-language="Hebrew"/);
  assert.match(html, /data-command="create-project">Create EditorLM Project/);
});

test("the EditorLM panel does not choose or copy an agent workflow prompt", () => {
  const html = getEditorLmPanelHtml({ initialized: true });
  assert.doesNotMatch(html, /In the Codex chat, type:/);
  assert.doesNotMatch(html, /copy-prompt/);
});

test("the EditorLM panel shows source and possible-misplacement counts without listing paths", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    sourceInventory: collectSourceInventory([
      "sources/cases/smith.pdf",
      "sources/archive.zip",
      "incoming/other-paper.docx",
    ]),
  });

  assert.match(html, /Source files<\/span><strong>1<\/strong>/);
  assert.match(html, /Unsupported files<\/span><strong>1<\/strong>/);
  assert.match(html, /Possible files outside <code>sources<\/code><\/span><strong>1<\/strong>/);
  assert.doesNotMatch(html, /incoming\/other-paper\.docx/);
});

test("the EditorLM panel distinguishes registered from pending files", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    sourceInventory: collectSourceInventory(["sources/notes.md", "sources/paper.pdf"]),
    basicProcessing: { registered: 1, failed: 0, pendingRegistration: 1 },
  });

  assert.match(html, /Registered<\/span><strong>1<\/strong>/);
  assert.match(html, /Pending registration<\/span><strong>1<\/strong>/);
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

test("the app chooses only the initialization action", () => {
  assert.equal(getPrimaryInitializationAction({ initialized: false })?.command, "editorlm.openSetup");
  assert.equal(getPrimaryInitializationAction({ initialized: true }), undefined);
});

test("the app does not inspect workflow artifacts or direct the user to a project stage", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.doesNotMatch(extensionSource, /PROJECT_SUBJECT\.md|CORPUS_MAP\.md/);
  assert.doesNotMatch(extensionSource, /Start Project Definition|Assess Source Processing|Review Evidence Gaps/);
  assert.doesNotMatch(extensionSource, /revealSourcesFolderIfNeeded|revealInExplorer/);
  assert.doesNotMatch(extensionSource, /workspace\.fs\.writeFile|copyFile|fs\.rename/);
});

test("project initialization and gateway calls enforce the shared one-time usage consent", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const bridgeSource = await readFile("src/integrations/editorLmBridge.ts", "utf8");
  assert.match(extensionSource, /if \(!await hasUsageConsent\(\)\)/);
  assert.match(extensionSource, /acceptUsageConsent\(\)/);
  assert.match(bridgeSource, /usage_consent_required/);
  assert.match(bridgeSource, /allowanceWarningLevel/);
  assert.match(bridgeSource, /used 75% of your EditorLM token allowance/);
  assert.match(bridgeSource, /token allowance is used up/);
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
    assert.match(agents, /editorlm-project-subject-start: v7/);
    assert.match(agents, /document-led Project Definition/);
    assert.match(agents, /Do not begin broader subject-directed Source Processing until the user approves/);
    assert.match(agents, /one paragraph of 3–5 sentences and no more than 120 words/);
    assert.match(agents, /Never expand `PROJECT_SUBJECT\.md` during later workflow steps/);
    assert.match(agents, /At the end of every response, state one clear next action/);
    assert.match(agents, /editorlm-canonical-status: v1/);
    assert.match(agents, /do not tell the user to run Source Processing again/);
    assert.match(agents, /editorlm-agent-workflow: v12/);
    assert.match(agents, /editorlm-concise-responses: v1/);
    assert.match(agents, /only the outcome or decision-essential information/);
    assert.match(agents, /does not shorten a project artifact/);
    assert.match(agents, /asks what to do next or how to continue/);
    assert.match(agents, /panel does not choose the workflow stage/);
    assert.ok(agents.indexOf("**Add sources:**") < agents.indexOf("**Project definition:**"));
    assert.match(agents, /Review Evidence Gaps/);
    assert.match(agents, /Before proposing `PLAN\.md`/);
    assert.match(agents, /EditorLM-managed scripts under `\.editorlm\/tools\/`/);

    const projectMap = await readFile(join(root, ".editorlm", "PROJECT_MAP.md"), "utf8");
    assert.match(projectMap, /# Project Map/);
    assert.match(projectMap, /\[Excluded documents\]\(excluded\/\)/);
    assert.match(projectMap, /editorlm_project_subject: agreed/);
    assert.match(projectMap, /compact directional context/);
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
    assert.match(skill, /do not ask the user to paste or restate a document/i);
    assert.match(skill, /named or clearly identified registered source/);
    assert.match(skill, /request itself is approval/);
    assert.match(skill, /smallest relevant scope.*wait for explicit approval/s);
    assert.match(skill, /\.editorlm\/tools\/README\.md/);
    assert.match(skill, /does not mark normal Source Processing as complete/);
    assert.match(skill, /outside `sources\/`.*ask the user to add it/s);
    assert.match(skill, /exactly one prose paragraph/);
    assert.match(skill, /3–5 complete sentences/);
    assert.match(skill, /hard maximum of 120 words/);
    assert.match(skill, /No Markdown headings, lists, tables, sections, source summaries, background narrative, or detailed requirements/);
    assert.match(skill, /Keep detailed requirements in the original source and move them into `PLAN\.md` only when planning needs them/);
    assert.doesNotMatch(skill, /Do not add, organize, process, or summarize source files in this skill/);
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
    assert.match(processingSkill, /source code, and supported text configuration/);
    assert.match(processingSkill, /HTML\/HTM, RTF, CSV/);
    assert.match(processingSkill, /parsed text, not an original binary file/);
    assert.match(processingSkill, /completion marker/);
    assert.match(processingSkill, /editorlm_source_processed: sources\/path\/to\/file\.ext/);
    assert.match(processingSkill, /automatic incremental embedding before corpus-wide completion/);
    assert.match(processingSkill, /Installation consent replaces a separate embedding approval/);
    assert.match(processingSkill, /Use `PROJECT_SUBJECT\.md` only as compact directional context/);
    assert.match(processingSkill, /Do not expand or rewrite it during Source Processing/);
    assert.match(processingSkill, /editorlm-long-document-decomposition: v1/);
    assert.match(processingSkill, /source byte size only as a preliminary signal/);
    assert.match(processingSkill, /about 25,000 readable tokens/);
    assert.match(processingSkill, /Codex—not an EditorLM splitting algorithm—chooses coherent boundaries/);
    assert.match(processingSkill, /physical derived section files under `\.editorlm\/processed\/<source-id>\/sections\/`/);
    assert.match(processingSkill, /`\.editorlm\/processed\/<source-id>\/DOCUMENT_MAP\.md`/);
    assert.match(processingSkill, /exact, ordered, non-overlapping text ranges/);
    assert.match(processingSkill, /must not become additional corpus sources/);
    assert.match(processingSkill, /summarize one section at a time/);
    assert.match(processingSkill, /long or dense text/);
    assert.doesNotMatch(processingSkill, /Stage\s+\d/);
    assert.doesNotMatch(processingSkill, /unsupported formats such as HTML or RTF/);
    const embeddingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "embedding", "SKILL.md"), "utf8");
    assert.match(embeddingSkill, /Automatically embed only sources whose required Source Processing artifacts are complete/);
    assert.match(embeddingSkill, /Corpus-wide Source Processing need not be complete/);
    assert.match(embeddingSkill, /do not present partial retrieval as whole-corpus coverage/);
    assert.match(embeddingSkill, /always pass an explicit source-path list/);
    assert.doesNotMatch(embeddingSkill, /Show the user the selected source count, changed\/reused chunk counts/);
    assert.match(embeddingSkill, /Do not ask for approval/);
    assert.match(embeddingSkill, /At 75% usage the extension warns the user/);
    assert.doesNotMatch(embeddingSkill, /time-limited search approval|eight-hour authorization/);
    for (const skillName of ["project-context", "source-processing", "evidence-review", "embedding", "research", "plan", "draft", "review", "verify"]) {
      const managedSkill = await readFile(join(root, ".editorlm", "skills", "defaults", skillName, "SKILL.md"), "utf8");
      assert.match(managedSkill, /editorlm-concise-responses: v1/);
      assert.match(managedSkill, /If the user asks for more detail, expand only the requested point/);
    }
    const evidenceReviewSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "evidence-review", "SKILL.md"), "utf8");
    assert.match(evidenceReviewSkill, /Review Evidence Gaps/);
    const planSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "plan", "SKILL.md"), "utf8");
    assert.match(planSkill, /Put detailed structure, requirements, assumptions, and decisions in `PLAN\.md`/);
    assert.match(planSkill, /Do not expand `PROJECT_SUBJECT\.md`/);
    const toolsReadme = await readFile(join(root, ".editorlm", "tools", "README.md"), "utf8");
    assert.match(toolsReadme, /Directly readable sources.*source code.*do not need a conversion command/);
    assert.match(toolsReadme, /create the local quote internally, and execute the valid quote without another approval prompt/);
    assert.doesNotMatch(toolsReadme, /create a local quote, present it/);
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
    assert.match(agents, /document-led Project Definition/);
    assert.match(agents, /Do not begin broader subject-directed Source Processing until the user approves/);
    assert.match(agents, /At the end of every response, state one clear next action/);
    assert.match(agents, /editorlm-agent-workflow: v12/);
    assert.match(agents, /editorlm-concise-responses: v1/);
    assert.match(agents, /one paragraph of 3–5 sentences and no more than 120 words/);
    assert.match(agents, /editorlm-managed-tools: v1/);
    const projectContextSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "project-context", "SKILL.md"), "utf8");
    assert.match(projectContextSkill, /request itself is approval/);
    assert.match(projectContextSkill, /does not mark normal Source Processing as complete/);
    const processingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assert.match(processingSkill, /Wait for explicit approval/);
    assert.match(processingSkill, /completion marker/);
    assert.match(processingSkill, /editorlm-long-document-decomposition: v1/);
    assert.match(processingSkill, /physical derived section files/);
    assert.match(processingSkill, /must not become additional corpus sources/);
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
    assert.match(agents, /editorlm-work-log: v3/);
    assert.match(agents, /application does not write workflow-log entries/);
    assert.match(agents, /Whenever you create or update a project artifact/);
    assert.doesNotMatch(agents, /After every meaningful completed step/);
    assert.match(log, /Short handoff record maintained by Codex/);
    assert.match(log, /automatic source-registration events/);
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
