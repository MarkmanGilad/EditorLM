import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import {
  defaultProjectFolders,
  getPrimaryInitializationAction,
} from "../src/core/projectWorkflow.js";
import { getEditorLmOpenFolderCommand } from "../src/core/editorLmProfile.js";
import {
  initializeProject,
  migrateProjectMapName,
  restoreEditorLmWorkflowDefaults,
  upgradeProjectEditorAssociations,
  upgradeProjectSubjectStartGuidance,
} from "../src/project/projectInitializer.js";
import {
  executeProjectStructureMigration,
  planProjectStructureMigration,
} from "../src/project/projectStructureMigration.js";
import { buildOcrSourceScript } from "../src/project/ocrSourceTool.js";
import { buildEvidencePdfTool } from "../src/project/evidencePdfTool.js";
import { buildHebrewDocxTool } from "../src/project/hebrewDocxTool.js";
import { buildSourceExtractorScript } from "../src/project/sourceExtractor.js";
import { ensureCodexSidebar, type CodexHost } from "../src/integrations/codexSidebar.js";
import {
  readPendingInstallerActivationRequest,
  removePendingInstallerActivationRequest,
  writeInstallerActivationReceipt,
} from "../src/integrations/installerActivation.js";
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

function wordCount(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

const managedSkillNames = [
  "project-context",
  "source-processing",
  "evidence-review",
  "embedding",
  "research",
  "plan",
  "draft",
  "review",
  "verify",
  "finalize",
  "evidence-packet",
  "medical-evidence-classification",
  "medical-committee-argument",
  "hebrew-docx-generation",
] as const;

function assertManagedSkillEnvelope(skill: string, name: string, maximumWords: number): void {
  assert.match(skill, new RegExp(`^---\\nname: ${name}\\ndescription: [^\\n]+\\n---`));
  assert.match(skill, /shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS\.md`/);
  assert.doesNotMatch(skill, /editorlm-response-language|editorlm-concise-responses|Converse with the user in/);
  assert.ok(wordCount(skill) <= maximumWords, `${name} must remain at or below ${maximumWords} words`);
}

async function runSourceExtractor(root: string, source: string, environment?: NodeJS.ProcessEnv): Promise<void> {
  await execFileAsync("python", [
    join(root, ".editorlm", "tools", "extract-source.py"),
    "--project-root", root,
    "--source", source,
  ], { env: environment });
}

async function runOcrSource(
  root: string,
  source: string,
  completeReview = false,
  environment?: NodeJS.ProcessEnv,
  agentVision = false,
  agentVisionPages?: string,
): Promise<void> {
  const args = [
    join(root, ".editorlm", "tools", "ocr-source.py"),
    "--project-root", root,
    "--source", source,
  ];
  if (completeReview) args.push("--complete-review");
  if (agentVision) args.push("--agent-vision");
  if (agentVisionPages) args.push("--agent-vision-pages", agentVisionPages);
  await execFileAsync("python", args, { env: environment });
}

async function fakeOcrEnvironment(root: string, includePdfRenderer = false): Promise<NodeJS.ProcessEnv> {
  const runtime = join(root, "fake-ocr-runtime");
  const tessdata = join(runtime, "tessdata");
  await mkdir(tessdata, { recursive: true });
  for (const language of ["eng", "heb", "osd"]) {
    await writeFile(join(tessdata, `${language}.traineddata`), "test fixture", "utf8");
  }
  const fake = join(runtime, "fake-tesseract.py");
  await writeFile(fake, `
import os, sys
from pathlib import Path

args = sys.argv[1:]
log = os.environ.get("FAKE_TESSERACT_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(" ".join(args) + "\\n")
if "--version" in args:
    print("tesseract v5.5.3")
elif "--psm" in args and args[args.index("--psm") + 1] == "0":
    print("Orientation in degrees: 0\\nRotate: 0")
else:
    output = Path(args[1])
    output.with_suffix(".txt").write_text("Raw OCR evidence with uncertain wording.\\n", encoding="utf-8")
    output.with_suffix(".tsv").write_text(
        "level\\tpage_num\\tblock_num\\tpar_num\\tline_num\\tword_num\\tleft\\ttop\\twidth\\theight\\tconf\\ttext\\n"
        "5\\t1\\t1\\t1\\t1\\t1\\t10\\t20\\t90\\t20\\t55\\tuncertain\\n"
        "5\\t1\\t1\\t1\\t1\\t2\\t105\\t20\\t80\\t20\\t96\\tevidence\\n",
        encoding="utf-8",
    )
`, "utf8");

  let pythonPath = process.env.PYTHONPATH;
  if (includePdfRenderer) {
    const modules = join(runtime, "modules");
    await mkdir(modules, { recursive: true });
    await writeFile(join(modules, "pypdfium2.py"), `
from PIL import Image

class Bitmap:
    def to_pil(self):
        return Image.new("RGB", (400, 600), "white")

class Page:
    def render(self, **kwargs):
        return Bitmap()

class PdfDocument:
    def __init__(self, path):
        self.path = path
    def __getitem__(self, index):
        return Page()
    def close(self):
        pass
`, "utf8");
    pythonPath = pythonPath ? `${modules}${process.platform === "win32" ? ";" : ":"}${pythonPath}` : modules;
  }
  return {
    ...process.env,
    PYTHONPATH: pythonPath,
    EDITORLM_OCR_TEST_MODE: "1",
    EDITORLM_TESSERACT_COMMAND_JSON: JSON.stringify(["python", fake]),
    EDITORLM_TESSDATA_DIR: tessdata,
    FAKE_TESSERACT_LOG: join(runtime, "calls.log"),
  };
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
    "work",
    ".editorlm",
    ".editorlm/excluded",
    ".editorlm/knowledge/corpus",
    ".editorlm/law/impairment-schedule",
    ".editorlm/processed",
    ".editorlm/skills/defaults",
    ".editorlm/skills/user",
    ".editorlm/state",
    ".editorlm/templates/defaults",
    ".editorlm/tmp",
    ".editorlm/tools",
    ".vscode",
  ]);
});

test("project setup copies the complete managed impairment schedule into hidden project state", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-impairment-schedule-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const sourceDirectory = join("resources", "Law");
    const targetDirectory = join(root, ".editorlm", "law", "impairment-schedule");
    for (const fileName of [
      "DisabilityStatue.pdf",
      "DisabilityStatue.html",
      "DisabilityStatue.docx",
      "DisabilityStatue.doc",
      "chapter_description.json",
      "para_ids.json",
      "statute_no_disability.json",
      "statute_dict.json",
      "editorlm_manifest.json",
    ]) {
      assert.deepEqual(
        await readFile(join(targetDirectory, fileName)),
        await readFile(join(sourceDirectory, fileName)),
        `${fileName} should be copied unchanged`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project setup opens Office formats with the local OOXML Viewer by default", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-office-viewer-settings-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const settings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as {
      "workbench.editorAssociations": Record<string, string>;
      "ooxmlViewer.useGoogleFonts": boolean;
      "ooxmlViewer.mcpServer.enabled": string;
    };
    assert.deepEqual(settings["workbench.editorAssociations"], {
      "*.md": "vscode.markdown.preview.editor",
      "*.markdown": "vscode.markdown.preview.editor",
      "*.pdf": "editorlm.pdfView",
      "*.docx": "ooxmlViewer.docxEditor",
      "*.xlsx": "ooxmlViewer.xlsxEditor",
      "*.pptx": "ooxmlViewer.pptxEditor",
    });
    assert.equal(settings["ooxmlViewer.useGoogleFonts"], false);
    assert.equal(settings["ooxmlViewer.mcpServer.enabled"], "never");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project setup preserves existing workspace settings while enabling clean view", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-existing-settings-"));
  try {
    await mkdir(join(root, ".vscode"), { recursive: true });
    await writeFile(join(root, ".vscode", "settings.json"), JSON.stringify({
      "files.exclude": { "**/*.tmp": true },
      "workbench.editorAssociations": {
        "*.md": "default",
        "*.docx": "office-viewer.docx",
        "*.pptx": "user.custom-pptx",
      },
      "editor.wordWrap": "on",
    }), "utf8");

    await initializeProject(root, { conversation: "English", artifact: "English" });
    const settings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as Record<string, any>;
    assert.deepEqual(settings["files.exclude"], {
      "**/*.tmp": true,
      "**/.editorlm": true,
      "**/.vscode": true,
      "**/AGENTS.md": true,
      "**/.gitignore": true,
    });
    assert.equal(settings["workbench.editorAssociations"]["*.md"], "default");
    assert.equal(settings["workbench.editorAssociations"]["*.docx"], "ooxmlViewer.docxEditor");
    assert.equal(settings["workbench.editorAssociations"]["*.pptx"], "user.custom-pptx");
    assert.equal(settings["editor.wordWrap"], "on");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("existing projects migrate the PDF association to EditorLM's packaged viewer", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const initializerSource = await readFile("src/project/projectInitializer.ts", "utf8");

  assert.match(extensionSource, /upgradeProjectEditorAssociations\(existingRoot\.fsPath\)/);
  assert.match(initializerSource, /export async function upgradeProjectEditorAssociations/);
  assert.match(initializerSource, /"\*\.pdf": "editorlm\.pdfView"/);
});

test("project-association upgrades create a missing .vscode folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-missing-vscode-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "# EditorLM project\n", "utf8");
    await upgradeProjectEditorAssociations(root);
    const settings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as {
      "workbench.editorAssociations": Record<string, string>;
    };
    assert.equal(settings["workbench.editorAssociations"]["*.pdf"], "editorlm.pdfView");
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

test("restoring EditorLM workflow defaults preserves sources, knowledge, user skills, and writing artifacts", async () => {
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
    await Promise.all(["base", "examples", "templates", "draft", "deliverables"].map((folder) => mkdir(join(root, folder), { recursive: true })));
    await writeFile(join(root, "base", "original.md"), "Original base\n", "utf8");
    await writeFile(join(root, "examples", "example.md"), "Example only\n", "utf8");
    await writeFile(join(root, "templates", "custom.docx"), "User template\n", "utf8");
    await writeFile(join(root, ".editorlm", "templates", "defaults", "Hebrew-Template.docx"), "Changed managed template\n", "utf8");
    await writeFile(join(root, "draft", "working.md"), "Working draft\n", "utf8");
    await writeFile(join(root, "deliverables", "final.docx"), "Binary placeholder\n", "utf8");
    await writeFile(join(root, "PLAN.md"), "Plan\n", "utf8");
    await writeFile(join(root, "VERIFICATION.md"), "Verification\n", "utf8");
    await writeFile(join(root, ".vscode", "settings.json"), JSON.stringify({
      "files.exclude": { "**/*.tmp": true },
      "editor.wordWrap": "on",
    }), "utf8");

    await restoreEditorLmWorkflowDefaults(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Converse with the user in: Hebrew/);
    assert.match(agents, /Keep user skills in `\.editorlm\/skills\/user\//);
    assert.doesNotMatch(agents, /Changed workflow/);
    const restoredSourceSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assertManagedSkillEnvelope(restoredSourceSkill, "source-processing", 470);
    await stat(join(root, ".editorlm", "skills", "defaults", "source-processing", "references", "long-document-decomposition.md"));
    await stat(join(root, ".editorlm", "skills", "defaults", "source-processing", "references", "targeted-visual-verification.md"));
    await stat(join(root, ".editorlm", "skills", "defaults", "project-context", "references", "document-led-definition.md"));
    await stat(join(root, ".editorlm", "skills", "defaults", "finalize", "references", "docx-templates.md"));
    await stat(join(root, ".editorlm", "skills", "defaults", "hebrew-docx-generation", "SKILL.md"));
    await stat(join(root, ".editorlm", "skills", "defaults", "evidence-packet", "SKILL.md"));
    assert.match(await readFile(join(root, ".editorlm", "tools", "extract-source.py"), "utf8"), /def extract_pdf/);
    assert.equal(await readFile(join(root, ".editorlm", "tools", "build_hebrew_docx.py"), "utf8"), buildHebrewDocxTool());
    assert.equal(await readFile(join(root, ".editorlm", "tools", "build-evidence-pdf.py"), "utf8"), buildEvidencePdfTool());
    await stat(join(root, ".editorlm", "skills", "user"));
    assert.equal(await readFile(join(root, ".editorlm", "skills", "user", "my-method", "SKILL.md"), "utf8"), "# My user skill\n");
    assert.equal(await readFile(join(root, "sources", "evidence.txt"), "utf8"), "Original evidence\n");
    assert.equal(await readFile(join(root, ".editorlm", "knowledge", "corpus", "GENERAL_SUMMARY.md"), "utf8"), "Existing summary\n");
    assert.equal(await readFile(join(root, "base", "original.md"), "utf8"), "Original base\n");
    assert.equal(await readFile(join(root, "examples", "example.md"), "utf8"), "Example only\n");
    assert.equal(await readFile(join(root, "templates", "custom.docx"), "utf8"), "User template\n");
    assert.deepEqual(
      await readFile(join(root, ".editorlm", "templates", "defaults", "Hebrew-Template.docx")),
      await readFile(join("resources", "templates", "defaults", "Hebrew-Template.docx")),
    );
    assert.equal(await readFile(join(root, "draft", "working.md"), "utf8"), "Working draft\n");
    assert.equal(await readFile(join(root, "deliverables", "final.docx"), "utf8"), "Binary placeholder\n");
    assert.equal(await readFile(join(root, "PLAN.md"), "utf8"), "Plan\n");
    assert.equal(await readFile(join(root, "VERIFICATION.md"), "utf8"), "Verification\n");
    assert.match(await readFile(join(root, ".editorlm", "skills", "defaults", "finalize", "SKILL.md"), "utf8"), /# Finalize/);
    const restoredSettings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as Record<string, any>;
    assert.deepEqual(restoredSettings["files.exclude"], { "**/*.tmp": true });
    assert.equal(restoredSettings["editor.wordWrap"], "on");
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
    "base/original.docx",
    "examples/model-report.pdf",
    "templates/custom.docx",
    "draft/working.md",
    "deliverables/final.pptx",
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

test("layout version 2 excludes only direct reserved source-material subtrees", () => {
  const inventory = collectSourceInventory([
    "sources/starter/original.docx",
    "sources/EXAMPLES/model.pdf",
    "sources/Templates/style.docx",
    "sources/research/examples/evidence.pdf",
    "sources/cases/templates/exhibit.pdf",
    "work/report.md",
  ], 2);

  assert.deepEqual(inventory.unprocessed.map((item) => item.path), [
    "sources/cases/templates/exhibit.pdf",
    "sources/research/examples/evidence.pdf",
  ]);
  assert.deepEqual(inventory.needsPlacementReview, []);

  const legacy = collectSourceInventory(["sources/examples/model.pdf"], 1);
  assert.deepEqual(legacy.unprocessed.map((item) => item.path), ["sources/examples/model.pdf"]);
});

test("reserved source-material paths are rejected by direct processing tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-reserved-source-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources", "starter"), { recursive: true });
    await writeFile(join(root, "sources", "starter", "original.txt"), "Protected starter\n", "utf8");
    assert.deepEqual(await processBasicSourcePath(root, "sources/starter/original.txt"), []);
    await assert.rejects(runSourceExtractor(root, "sources/starter/original.txt"), /Reserved source-material path is not evidence/);
    await assert.rejects(runOcrSource(root, "sources/starter/original.txt"), /Reserved source-material path is not evidence/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("simplified-structure migration preflights conflicts and is repeat-safe", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-layout-migration-"));
  try {
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await writeFile(join(root, ".editorlm", "WORK_LOG.md"), "# Work Log\n", "utf8");
    await mkdir(join(root, "base"));
    await mkdir(join(root, "draft"));
    await writeFile(join(root, "base", "start.md"), "Starter\n", "utf8");
    await writeFile(join(root, "draft", "report.md"), "Report\n", "utf8");
    await writeFile(join(root, "PLAN.md"), "Plan\n", "utf8");

    const plan = await planProjectStructureMigration(root);
    assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.moves, [
      { from: "base/start.md", to: "sources/starter/start.md" },
      { from: "draft/report.md", to: "work/report.md" },
      { from: "PLAN.md", to: "work/PLAN.md" },
    ]);
    await executeProjectStructureMigration(root, plan);
    assert.equal(await readFile(join(root, "sources", "starter", "start.md"), "utf8"), "Starter\n");
    assert.equal(await readFile(join(root, "work", "report.md"), "utf8"), "Report\n");
    assert.equal(await readFile(join(root, "work", "PLAN.md"), "utf8"), "Plan\n");
    const settings = JSON.parse(await readFile(join(root, ".editorlm", "state", "project-settings.json"), "utf8")) as { layoutVersion: number };
    assert.equal(settings.layoutVersion, 2);
    assert.match(await readFile(join(root, ".editorlm", "WORK_LOG.md"), "utf8"), /Migrated the project to the simplified sources\/work layout/);
    assert.deepEqual(await planProjectStructureMigration(root), { moves: [], conflicts: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("simplified-structure migration reports every stable collision before changing files", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-layout-conflict-"));
  try {
    await mkdir(join(root, "draft"));
    await mkdir(join(root, "deliverables"));
    await mkdir(join(root, "work"));
    await writeFile(join(root, "draft", "same.md"), "Draft\n", "utf8");
    await writeFile(join(root, "deliverables", "same.md"), "Final\n", "utf8");
    await writeFile(join(root, "work", "same.md"), "Existing\n", "utf8");

    const plan = await planProjectStructureMigration(root);
    assert.deepEqual(plan.conflicts, [
      { from: "deliverables/same.md", to: "work/same.md" },
      { from: "draft/same.md", to: "work/same.md" },
    ]);
    await assert.rejects(executeProjectStructureMigration(root, plan), /unresolved path conflicts/);
    assert.equal(await readFile(join(root, "draft", "same.md"), "utf8"), "Draft\n");
    assert.equal(await readFile(join(root, "deliverables", "same.md"), "utf8"), "Final\n");
    assert.equal(await readFile(join(root, "work", "same.md"), "utf8"), "Existing\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources", "notes.md"), "# Notes\n\nA local source.\n", "utf8");

    const result = await processBasicTextSource(root, "sources/notes.md");

    assert.equal(result.outcome, "processed");
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, {
        format: string;
        lastProcessed: { characterCount: number; lineCount: number; estimatedTokenCount: number };
      }>;
    };
    assert.equal(registry.sources["sources/notes.md"].format, "markdown");
    assert.equal(registry.sources["sources/notes.md"].lastProcessed.characterCount, 25);
    assert.equal(registry.sources["sources/notes.md"].lastProcessed.lineCount, 4);
    assert.equal(registry.sources["sources/notes.md"].lastProcessed.estimatedTokenCount, 7);
    const log = await readFile(join(root, ".editorlm", "state", "processing-log.jsonl"), "utf8");
    assert.match(log, /"outcome":"processed"/);
    assert.equal(await readFile(join(root, "sources", "notes.md"), "utf8"), "# Notes\n\nA local source.\n");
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
    const locations = extracted.locations as { entries: Array<{ sourcePath?: string; pageNumber?: number }> };
    assert.equal(locations.entries[0].sourcePath, "sources/evidence.pdf");
    assert.equal(locations.entries[0].pageNumber, 1);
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

test("Stage 10 OCR creates a review queue and only publishes reviewed canonical text", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-image-ocr-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const imagePath = join(root, "sources", "scan.png");
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", imagePath]);
    const original = await readFile(imagePath);
    const environment = await fakeOcrEnvironment(root);
    const unsupportedOverride = { ...environment };
    delete unsupportedOverride.EDITORLM_OCR_TEST_MODE;
    await assert.rejects(runOcrSource(root, "sources/scan.png", false, unsupportedOverride), /available only to EditorLM's automated OCR tests/);

    await runOcrSource(root, "sources/scan.png", false, environment);

    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    let registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, {
        lastAttempt: { outcome: string };
        ocrPending?: { reviewQueuePath: string; correctionsPath: string; reviewStatus: string };
        lastProcessed?: { parsedTextPath: string; locationMapPath: string; ocrReviewStatus: string };
      }>;
    };
    const pending = registry.sources["sources/scan.png"].ocrPending!;
    assert.equal(registry.sources["sources/scan.png"].lastAttempt.outcome, "review-required");
    assert.equal(pending.reviewStatus, "required");
    const queue = JSON.parse(await readFile(join(root, ...pending.reviewQueuePath.split("/")), "utf8")) as {
      items: Array<{ id: string; reasons: string[]; imagePath: string; lowConfidenceRegions: unknown[] }>;
    };
    assert.equal(queue.items[0].id, "page-0001");
    assert.ok(queue.items[0].reasons.includes("low-confidence"));
    assert.ok(queue.items[0].reasons.includes("deterministic-sample"));
    await stat(join(root, ...queue.items[0].imagePath.split("/")));
    const artifactRoot = pending.reviewQueuePath.split("/").slice(0, -2);
    await assert.rejects(stat(join(root, ...artifactRoot, "parsed-text.txt")));

    await assert.rejects(runOcrSource(root, "sources/scan.png", true, environment), /OCR review is incomplete/);
    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ itemId: "page-0001", status: "corrected", reviewedText: "Reviewed OCR evidence." })}\n`,
      "utf8",
    );
    await runOcrSource(root, "sources/scan.png", true, environment);

    registry = JSON.parse(await readFile(registryPath, "utf8"));
    const processed = registry.sources["sources/scan.png"].lastProcessed!;
    assert.equal(registry.sources["sources/scan.png"].lastAttempt.outcome, "processed");
    assert.equal(processed.ocrReviewStatus, "complete");
    assert.equal(registry.sources["sources/scan.png"].ocrPending, undefined);
    assert.match(await readFile(join(root, ...processed.parsedTextPath.split("/")), "utf8"), /Reviewed OCR evidence/);
    const locations = JSON.parse(await readFile(join(root, ...processed.locationMapPath.split("/")), "utf8"));
    assert.match(JSON.stringify(locations), /ocr-reviewed-corrected/);
    assert.equal(locations.entries[0].sourcePath, "sources/scan.png");
    assert.equal(locations.entries[0].pageNumber, 1);
    assert.deepEqual(await readFile(imagePath), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 10 agent vision renders without Tesseract and requires a complete page transcription", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-agent-vision-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const imagePath = join(root, "sources", "hebrew-scan.png");
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", imagePath]);
    const original = await readFile(imagePath);

    await runOcrSource(root, "sources/hebrew-scan.png", false, undefined, true);

    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    let registry = JSON.parse(await readFile(registryPath, "utf8"));
    const pending = registry.sources["sources/hebrew-scan.png"].ocrPending;
    assert.equal(pending.recognitionMode, "agent-vision");
    assert.equal(pending.ocrPageCount, 0);
    assert.equal(pending.visionPageCount, 1);
    const queue = JSON.parse(await readFile(join(root, ...pending.reviewQueuePath.split("/")), "utf8"));
    assert.deepEqual(queue.items[0].reasons, ["agent-vision-transcription"]);
    await assert.rejects(runOcrSource(root, "sources/hebrew-scan.png", true), /review is incomplete/);

    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ itemId: "page-0001", status: "confirmed" })}\n`,
      "utf8",
    );
    await assert.rejects(runOcrSource(root, "sources/hebrew-scan.png", true), /needs a complete corrected transcription/);
    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ itemId: "page-0001", status: "corrected", reviewedText: "Visible page." })}\n${JSON.stringify({ itemId: "page-9999", status: "corrected", reviewedText: "Unknown page." })}\n`,
      "utf8",
    );
    await assert.rejects(runOcrSource(root, "sources/hebrew-scan.png", true), /unknown page items/);
    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ itemId: "page-0001", status: "corrected", reviewedText: "תמלול חזותי מאומת." })}\n`,
      "utf8",
    );
    await runOcrSource(root, "sources/hebrew-scan.png", true);

    registry = JSON.parse(await readFile(registryPath, "utf8"));
    const processed = registry.sources["sources/hebrew-scan.png"].lastProcessed;
    assert.equal(processed.recognitionMode, "agent-vision");
    assert.equal(processed.visionPageCount, 1);
    assert.match(processed.kind, /agent-vision-reviewed/);
    assert.match(await readFile(join(root, ...processed.parsedTextPath.split("/")), "utf8"), /תמלול חזותי מאומת/);
    assert.match(JSON.stringify(JSON.parse(await readFile(join(root, ...processed.locationMapPath.split("/")), "utf8"))), /agent-vision-transcribed/);
    assert.deepEqual(await readFile(imagePath), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 10 OCR resumes unchanged pages and invalidates them when its runtime data changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-pdf-ocr-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const sourcePath = join(root, "sources", "scan.pdf");
    const source = buildSelectablePdf("");
    await writeFile(sourcePath, source);
    const environment = await fakeOcrEnvironment(root, true);

    await runOcrSource(root, "sources/scan.pdf", false, environment);
    await runOcrSource(root, "sources/scan.pdf", false, environment);

    let log = await readFile(environment.FAKE_TESSERACT_LOG!, "utf8");
    assert.equal((log.match(/ txt tsv$/gm) ?? []).length, 1);
    await writeFile(join(environment.EDITORLM_TESSDATA_DIR!, "eng.traineddata"), "changed test fixture", "utf8");
    await runOcrSource(root, "sources/scan.pdf", false, environment);
    log = await readFile(environment.FAKE_TESSERACT_LOG!, "utf8");
    assert.equal((log.match(/ txt tsv$/gm) ?? []).length, 2);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8")) as {
      sources: Record<string, { ocrPending: { ocrPageCount: number; reviewQueuePath: string } }>;
    };
    assert.equal(registry.sources["sources/scan.pdf"].ocrPending.ocrPageCount, 1);
    const queue = JSON.parse(await readFile(join(root, ...registry.sources["sources/scan.pdf"].ocrPending.reviewQueuePath.split("/")), "utf8"));
    assert.equal(queue.items[0].page, 1);
    assert.deepEqual(await readFile(sourcePath), source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 10 OCR preserves usable PDF text and OCRs only the scanned page", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-mixed-pdf-ocr-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const selectablePath = join(root, "selectable.pdf");
    const scannedPath = join(root, "scanned.pdf");
    const sourcePath = join(root, "sources", "mixed.pdf");
    await writeFile(selectablePath, buildSelectablePdf("This selectable evidence remains authoritative and is long enough to avoid OCR processing."));
    await writeFile(scannedPath, buildSelectablePdf(""));
    await execFileAsync("python", ["-c", [
      "from pypdf import PdfReader, PdfWriter",
      "import sys",
      "w=PdfWriter()",
      "[w.add_page(p) for name in sys.argv[1:3] for p in PdfReader(name).pages]",
      "f=open(sys.argv[3],'wb'); w.write(f); f.close()",
    ].join(";"), selectablePath, scannedPath, sourcePath]);
    const environment = await fakeOcrEnvironment(root, true);

    await runOcrSource(root, "sources/mixed.pdf", false, environment);

    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const queuePath = registry.sources["sources/mixed.pdf"].ocrPending.reviewQueuePath as string;
    const artifactRoot = join(root, ...queuePath.split("/").slice(0, -2));
    const manifest = JSON.parse(await readFile(join(artifactRoot, "ocr", "manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((page: { mode: string }) => page.mode), ["selectable", "ocr"]);
    assert.match(await readFile(join(artifactRoot, "ocr", "raw", "page-0001.txt"), "utf8"), /selectable evidence remains authoritative/);
    const queue = JSON.parse(await readFile(join(root, ...queuePath.split("/")), "utf8"));
    assert.equal(queue.items[0].page, 2);
    const log = await readFile(environment.FAKE_TESSERACT_LOG!, "utf8");
    assert.equal((log.match(/ txt tsv$/gm) ?? []).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 10 routes individual scanned pages through OCR or agent vision in one source", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-mixed-page-routing-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const selectablePath = join(root, "selectable.pdf");
    const blankPath = join(root, "blank.pdf");
    const sourcePath = join(root, "sources", "mixed-routing.pdf");
    await writeFile(selectablePath, buildSelectablePdf("A selectable first page remains authoritative and sufficiently substantial."));
    await writeFile(blankPath, buildSelectablePdf(""));
    await execFileAsync("python", ["-c", [
      "from pypdf import PdfReader, PdfWriter",
      "import sys",
      "w=PdfWriter()",
      "[w.add_page(p) for name in [sys.argv[1],sys.argv[2],sys.argv[2]] for p in PdfReader(name).pages]",
      "f=open(sys.argv[3],'wb'); w.write(f); f.close()",
    ].join(";"), selectablePath, blankPath, sourcePath]);
    const environment = await fakeOcrEnvironment(root, true);

    await runOcrSource(root, "sources/mixed-routing.pdf", false, environment);
    await runOcrSource(root, "sources/mixed-routing.pdf", false, environment, false, "2");

    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const queuePath = registry.sources["sources/mixed-routing.pdf"].ocrPending.reviewQueuePath as string;
    const artifactRoot = join(root, ...queuePath.split("/").slice(0, -2));
    const manifest = JSON.parse(await readFile(join(artifactRoot, "ocr", "manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((page: { mode: string }) => page.mode), ["selectable", "agent-vision", "ocr"]);
    const queue = JSON.parse(await readFile(join(root, ...queuePath.split("/")), "utf8"));
    assert.deepEqual(queue.items.map((item: { page: number }) => item.page), [2, 3]);
    assert.deepEqual(queue.items[0].reasons, ["agent-vision-transcription"]);
    const log = await readFile(environment.FAKE_TESSERACT_LOG!, "utf8");
    assert.equal((log.match(/ txt tsv$/gm) ?? []).length, 2, "the unchanged OCR page is reused after routing discovery");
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

test("EditorLM contributes its setup and registration-status view in its own Activity Bar container", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    author?: string;
    activationEvents: string[];
    scripts: Record<string, string>;
    extensionDependencies: string[];
    dependencies?: Record<string, string>;
    contributes: {
      customEditors?: Array<{ viewType: string; displayName: string; selector: Array<{ filenamePattern: string }> }>;
      views?: Record<string, Array<{ id: string; name: string; icon?: string; type?: string }>>;
      viewsContainers?: {
        activitybar?: Array<{ id: string; title: string; icon: string }>;
      };
    };
  };

  assert.deepEqual(manifest.contributes.viewsContainers?.activitybar, [{
    id: "editorlm-activitybar",
    title: "EditorLM",
    icon: "media/editorlm.svg",
  }]);
  assert.deepEqual(manifest.contributes.views?.["editorlm-activitybar"], [{
    id: "editorlm.home",
    name: "EditorLM",
    type: "webview",
    visibility: "visible",
  }]);
  assert.equal(manifest.contributes.views?.explorer, undefined);
  assert.equal(manifest.author, "Gilad Markman");
  assert.ok(manifest.activationEvents.includes("onStartupFinished"));
  assert.ok(manifest.activationEvents.includes("onUri"));
  assert.ok(manifest.extensionDependencies.includes("openai.chatgpt"));
  assert.equal(manifest.extensionDependencies.includes("mathematic.vscode-pdf"), false);
  assert.ok(!manifest.extensionDependencies.includes("KunalPathak.safe-pdf-viewer"));
  assert.ok(manifest.extensionDependencies.includes("silurus.office-open-xml-viewer"));
  assert.ok(manifest.extensionDependencies.includes("pdconsec.vscode-print"));
  assert.deepEqual(manifest.contributes.customEditors, [{
    viewType: "editorlm.pdfView",
    displayName: "EditorLM PDF Viewer",
    selector: [{ filenamePattern: "*.pdf" }],
    priority: "default",
  }]);
  assert.equal(manifest.extensionDependencies.includes("imfing.office-viewer-vscode"), false);
  assert.match(manifest.scripts["package:vsix"], /vsce package/);
  assert.match(manifest.scripts["package:vsix"], /--no-dependencies/);
  assert.match(manifest.scripts["package:vsix"], /release\\editorlm-/);
  assert.match(manifest.scripts["install:local"], /--install-extension/);
  assert.match(manifest.scripts["install:local"], /release\\editorlm-/);
  assert.match(manifest.scripts["install:local"], /--force/);
  assert.equal(manifest.dependencies?.["node-html-parser"], undefined);
  const vscodeIgnore = await readFile(".vscodeignore", "utf8");
  assert.doesNotMatch(vscodeIgnore, /^node_modules\/$/m);
  assert.doesNotMatch(vscodeIgnore, /^resources\//m);
  const builtInTemplate = await readFile(join("resources", "templates", "defaults", "Hebrew-Template.docx"));
  assert.deepEqual(builtInTemplate.subarray(0, 2), Buffer.from("PK"));
  assert.match(vscodeIgnore, /^installer\/$/m);
  assert.match(vscodeIgnore, /^release\/$/m);
  assert.match(vscodeIgnore, /^scripts\/$/m);
  assert.match(vscodeIgnore, /^python-requirements-dev\.txt$/m);
  const readme = await readFile("README.md", "utf8");
  assert.match(readme, /source-grounded writing/i);
  assert.match(readme, /Author:\*\* Gilad Markman/);
});

test("the canonical Windows installer opens one setup window and installs the adjacent VSIX", async () => {
  const installerBytes = await readFile("installer/Install-EditorLM.ps1");
  const installer = await readFile("installer/Install-EditorLM.ps1", "utf8");
  const runtimeRequirements = await readFile("installer/python-requirements-runtime.txt", "utf8");
  const ocrRuntimeManifest = JSON.parse(await readFile("installer/ocr-runtime-manifest.json", "utf8"));
  const generatedOcrTool = buildOcrSourceScript();
  const bundleBuilder = await readFile("scripts/build-installer.ps1", "utf8");
  const installerDefinition = await readFile("installer/EditorLM.iss", "utf8");

  assert.ok(installerBytes.every((value) => value <= 0x7f));
  assert.match(installer, /editorlm-\*\.vsix/);
  assert.match(installer, /Get-Command\s+"code\.cmd"/);
  assert.match(installer, /https:\/\/update\.code\.visualstudio\.com\/latest\/win32-x64-user\/stable/);
  assert.match(installer, /--install-extension/);
  assert.match(installer, /--force/);
  assert.match(installer, /editorLmProfile = "EditorLM"/);
  assert.match(installer, /function Ensure-EditorLmProfile/);
  assert.match(installer, /function Test-EditorLmProfile/);
  assert.match(installer, /Invoke-VsCodeCliCapture \$CodeCommand @\("--profile", \$editorLmProfile, "--list-extensions"\)/);
  assert.match(installer, /Start-EditorLmWindow \$CodeCommand/);
  assert.match(installer, /Ensure-EditorLmProfile \$codeCommand/);
  assert.match(installer, /function Set-WelcomeContent/);
  assert.doesNotMatch(installer, /ShowWindowAsync|StartContinuousHide|Close-EditorLmBootstrapWindow/);
  assert.match(installer, /function Install-ProfileExtension/);
  assert.match(installer, /\[switch\]\$Force/);
  assert.match(installer, /if \(\$Force\) \{\s*\$installArguments \+= "--force"/);
  assert.match(installer, /Install-ProfileExtension \$codeCommand \$dependency\.Id \$dependency\.Name -Force/);
  assert.match(installer, /Install-ProfileExtension \$codeCommand \$vsixFiles\[0\]\.FullName .* -Force/);
  assert.match(installer, /function Start-VsCodeCliProcess/);
  assert.match(installer, /System\.Diagnostics\.ProcessStartInfo/);
  assert.match(installer, /function Resolve-VsCodeInstallation/);
  assert.match(installer, /Get-Content -Raw -LiteralPath \$CodeCommand/);
  assert.match(installer, /\$cliMatch\.Groups\["relative"\]\.Value/);
  assert.match(installer, /FileName = \$installation\.Executable/);
  assert.match(installer, /EnvironmentVariables\["ELECTRON_RUN_AS_NODE"\] = "1"/);
  assert.match(installer, /WindowStyle = \[System\.Diagnostics\.ProcessWindowStyle\]::Hidden/);
  assert.match(installer, /CreateNoWindow = \$true/);
  assert.match(installer, /UseShellExecute = \$false/);
  assert.doesNotMatch(installer, /FileName = \$env:ComSpec/);
  assert.doesNotMatch(installer, /Start-Process -FilePath \$[Cc]odeCommand/);
  assert.doesNotMatch(installer, /& \$[Cc]odeCommand/);
  assert.doesNotMatch(installer, /Start-Process -FilePath \$CodeCommand -ArgumentList @\(/);
  assert.match(installer, /"--do-not-include-pack-dependencies"/);
  assert.match(installer, /WaitForExit\(180000\)/);
  assert.match(installer, /\$installProcess\.WaitForExit\(\)/);
  assert.match(installer, /\$installExitCode = \$installProcess\.ExitCode/);
  assert.match(installer, /\$installProcess\.Dispose\(\)/);
  assert.match(installer, /taskkill\.exe \/PID \$installProcess\.Id \/T \/F/);
  assert.match(installer, /openai\.chatgpt/);
  assert.doesNotMatch(installer, /mathematic\.vscode-pdf/);
  assert.match(installer, /silurus\.office-open-xml-viewer/);
  assert.match(installer, /pdconsec\.vscode-print/);
  const macInstaller = await readFile("installer/macos/Install-EditorLM.command", "utf8");
  assert.match(macInstaller, /install_profile_extension "\$CODE_COMMAND" "openai\.chatgpt" "Codex" force/);
  assert.doesNotMatch(macInstaller, /mathematic\.vscode-pdf/);
  assert.match(macInstaller, /install_profile_extension "\$CODE_COMMAND" "silurus\.office-open-xml-viewer" "Office Open XML Viewer" force/);
  assert.match(macInstaller, /install_profile_extension "\$CODE_COMMAND" "pdconsec\.vscode-print" "Print" force/);
  assert.match(installer, /Remove-LegacyProfileExtension \$codeCommand "imfing\.office-viewer-vscode"/);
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
  assert.match(installer, /import bs4, openpyxl, pypdf, pypdfium2, docx, pptx, xlrd/);
  assert.match(installer, /from PIL import Image/);
  assert.match(installer, /tesseractVersion = "5\.5\.3"/);
  assert.match(installer, /tesseract-ocr-w64-setup-5\.5\.3\.20260724\.exe/);
  assert.match(installer, /tesseractInstallerSha256 = "BEE9E3434BD94FD65387D9BE28CD467A41F61B1275383B55B0F59A1331270AE4"/);
  assert.match(installer, /function Install-EditorLmOcrRuntime/);
  assert.match(installer, /function Install-EditorLmOcrLanguageData/);
  assert.match(installer, /function Test-EditorLmOcrRuntime/);
  assert.match(installer, /"eng" = "7D4322BD2A7749724879683FC3912CB542F19906C83BCC1A52132556427170B2"/);
  assert.match(installer, /"heb" = "11F9E43AB227F786352A50F75C94C2E9906F1BABA86D93276DA19DA7CE0904DB"/);
  assert.match(installer, /"osd" = "9CF5D576FCC47564F11265841E5CA839001E7E6F38FF7F7AACF46D15A96B00FF"/);
  assert.match(installer, /raw\.githubusercontent\.com\/tesseract-ocr\/tessdata_fast\/\$tesseractLanguageDataCommit/);
  assert.match(installer, /Install-EditorLmOcrLanguageData/);
  assert.match(installer, /"\/S"/);
  assert.match(installer, /"\/D=\$tesseractRuntimeRoot"/);
  assert.match(installer, /Install-EditorLmOcrRuntime/);
  assert.equal(ocrRuntimeManifest.windows.engine.version, "5.5.3.20260724");
  assert.match(installer, new RegExp(ocrRuntimeManifest.windows.engine.sha256));
  assert.match(installer, new RegExp(ocrRuntimeManifest.windows.languageData.files["eng.traineddata"]));
  assert.match(installer, new RegExp(ocrRuntimeManifest.windows.languageData.files["heb.traineddata"]));
  assert.match(installer, new RegExp(ocrRuntimeManifest.windows.languageData.files["osd.traineddata"]));
  assert.match(generatedOcrTool, new RegExp(ocrRuntimeManifest.windows.languageData.files["eng.traineddata"].toLowerCase()));
  assert.match(generatedOcrTool, new RegExp(ocrRuntimeManifest.windows.languageData.files["heb.traineddata"].toLowerCase()));
  assert.match(generatedOcrTool, new RegExp(ocrRuntimeManifest.windows.languageData.files["osd.traineddata"].toLowerCase()));
  assert.equal(ocrRuntimeManifest.windows.languageData.commit, "87416418657359cb625c412a48b6e1d6d41c29bd");
  assert.match(runtimeRequirements, /^beautifulsoup4==4\.13\.4$/m);
  assert.match(runtimeRequirements, /^pypdf==5\.9\.0$/m);
  assert.match(runtimeRequirements, /^pypdfium2==5\.13\.0$/m);
  assert.match(runtimeRequirements, /^Pillow==12\.3\.0$/m);
  assert.doesNotMatch(runtimeRequirements, /^xlwt==/m);
  assert.match(bundleBuilder, /Inno Setup 6\\ISCC\.exe/);
  assert.match(bundleBuilder, /EditorLM-Setup-\$Version\.exe/);
  assert.match(bundleBuilder, /ASCII-only installer text for Windows PowerShell 5\.1 compatibility/);
  assert.match(bundleBuilder, /Management\.Automation\.Language\.Parser/);
  assert.doesNotMatch(bundleBuilder, /SingleWindow|DSingleWindowPrototype/);
  await assert.rejects(access("installer/Install-EditorLM-SingleWindow.ps1"));
  await assert.rejects(access("installer/Install-EditorLM.cmd"));
  assert.match(installerDefinition, /#define SetupOutputName "EditorLM-Setup-" \+ Version/);
  assert.match(installerDefinition, /OutputBaseFilename=\{#SetupOutputName\}/);
  assert.match(installerDefinition, /DestDir: "\{tmp\}"; Flags: deleteafterinstall/);
  assert.doesNotMatch(installerDefinition, /Install-EditorLM\.cmd/);
  assert.match(installerDefinition, /Install-EditorLM\.ps1/);
  assert.match(installerDefinition, /python-requirements-runtime\.txt/);
  assert.match(installerDefinition, /SW_HIDE/);
  assert.match(installerDefinition, /ewWaitUntilTerminated/);
  assert.match(installerDefinition, /install-\{#Version\}\.log/);
  assert.match(installerDefinition, /LoadStringFromFile\(LogPath, LogContents\)/);
  assert.match(installerDefinition, /No diagnostic log was written/);
  assert.match(installerDefinition, /npbstMarquee/);
  assert.match(installerDefinition, /CreateInputOptionPage/);
  assert.match(installerDefinition, /UsageConsentPage\.Values\[0\]/);
  assert.match(installerDefinition, /UsageConsentPage\.Values\[1\]/);
  assert.match(installerDefinition, /chatGptAccountAccepted/);
  assert.match(installerDefinition, /editorLmTokenCostsAccepted/);
  assert.match(installerDefinition, /codexToolsAccepted/);
  assert.match(installerDefinition, /allows its five local Codex tools/);
  assert.match(installerDefinition, /VS Code will open one EditorLM window and show live setup progress/);
  assert.match(installerDefinition, /If that window shows Restricted Mode, click Restricted Mode, choose Trust/);
  assert.match(installer, /ACTION REQUIRED: APPROVE RESTRICTED MODE/);
  assert.match(installer, /SETUP WILL NOT CONTINUE UNTIL YOU APPROVE TRUST/);
  assert.doesNotMatch(installer, /[^\x00-\x7F]/);
  assert.doesNotMatch(installerDefinition, /SingleWindowPrototype|Install-EditorLM-SingleWindow/);
  const postInstallBody = installerDefinition.slice(installerDefinition.indexOf("procedure CurStepChanged"));
  assert.ok(postInstallBody.indexOf("SaveUsageConsent();") < postInstallBody.indexOf("Exec(ExpandConstant"));
  assert.match(installerDefinition, /usage-consent\.json/);
  assert.match(installerDefinition, /function InitializeSetup\(\): Boolean;/);
  assert.match(installerDefinition, /if WizardSilent then/);
  assert.match(installerDefinition, /Silent installation is not supported because EditorLM requires two usage acknowledgements/);
  assert.match(installerDefinition, /Result := False;/);
});

test("the canonical Windows installer verifies activation and keeps Workspace Trust enabled", async () => {
  const installer = await readFile("installer/Install-EditorLM.ps1", "utf8");
  const extension = await readFile("src/extension.ts", "utf8");
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    activationEvents: string[];
    capabilities: { untrustedWorkspaces: { supported: boolean } };
    scripts: Record<string, string>;
  };

  assert.match(installer, /function Initialize-EditorLmActivationRequest/);
  assert.match(installer, /function Wait-EditorLmActivation/);
  assert.match(installer, /EditorLM-extension-activation-request\.json/);
  assert.doesNotMatch(installer, /--open-url|\$activationUri/);
  assert.match(installer, /EditorLM-extension-activation-\$activationNonce\.json/);
  assert.match(installer, /AddMinutes\(10\)/);
  assert.match(installer, /did not confirm activation in the open window within 10 minutes/);
  assert.doesNotMatch(installer, /Start-Sleep -Seconds 2/);
  assert.doesNotMatch(installer, /security\.workspace\.trust\.enabled/);
  assert.match(extension, /readPendingInstallerActivationRequest\(\)/);
  assert.match(extension, /removePendingInstallerActivationRequest\(\)/);
  assert.match(extension, /closeInstallerTabs\(accountState\)/);
  assert.match(extension, /accountState !== "active"/);
  assert.match(extension, /activeWelcomePanel\?\.dispose\(\)/);
  assert.match(extension, /"EditorLM", "WELCOME\.md"/);
  assert.match(extension, /tab\.label === "Welcome"/);
  assert.match(extension, /writeInstallerActivationReceipt\(installerActivation\)/);
  assert.deepEqual(manifest.activationEvents, ["onStartupFinished", "onUri"]);
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, true);
  assert.match(manifest.scripts["package:installer"], /build-installer\.ps1/);
  assert.equal(manifest.scripts["package:installer:single-window"], undefined);
});

test("a fresh installer activation file is resolved to its nonce-bound receipt", async () => {
  const nonce = "ed60a224-6e96-45db-a7d7-eb5d61ee05be";
  const requestPath = join(tmpdir(), `EditorLM-activation-request-test-${nonce}.json`);
  await writeFile(requestPath, JSON.stringify({ schemaVersion: 1, nonce, createdAt: new Date().toISOString() }));
  try {
    const request = await readPendingInstallerActivationRequest(requestPath);
    assert.ok(request);
    assert.equal(request.nonce, nonce);
    assert.equal(request.receiptPath, join(tmpdir(), `EditorLM-extension-activation-${nonce}.json`));
    await removePendingInstallerActivationRequest(requestPath);
    await assert.rejects(readFile(requestPath), /ENOENT/);
  } finally {
    await rm(requestPath, { force: true });
  }
});

test("installer activation files reject expired requests", async () => {
  const nonce = "94d1e410-0b89-4e49-8b47-a09db3d1a369";
  const requestPath = join(tmpdir(), `EditorLM-activation-request-test-${nonce}.json`);
  await writeFile(requestPath, JSON.stringify({ schemaVersion: 1, nonce, createdAt: "2020-01-01T00:00:00Z" }));
  try {
    await assert.rejects(readPendingInstallerActivationRequest(requestPath), /invalid or expired/);
  } finally {
    await rm(requestPath, { force: true });
  }
});

test("installer activation receipts accept only a UUID-bound request", async () => {
  const nonce = "61d4c4f2-818c-4dc5-9aa7-643d10f5046f";
  const request = { nonce, receiptPath: join(tmpdir(), `EditorLM-extension-activation-${nonce}.json`) };

  try {
    await writeInstallerActivationReceipt(request);
    const receipt = JSON.parse(await readFile(request.receiptPath, "utf8")) as Record<string, unknown>;
    assert.deepEqual(receipt, { schemaVersion: 1, nonce, activated: true });
    await assert.rejects(writeInstallerActivationReceipt(request));
  } finally {
    await rm(request.receiptPath, { force: true });
  }
});

test("the macOS beta installer uses the verified single-window flow and preserves package permissions", async () => {
  const installer = await readFile("installer/macos/Install-EditorLM.command", "utf8");
  const consent = await readFile("installer/macos/EditorLM-Consent.js", "utf8");
  const readme = await readFile("installer/macos/README.txt", "utf8");
  const builder = await readFile("scripts/build-macos-installer.py", "utf8");
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as { scripts: Record<string, string> };

  assert.match(installer, /^#!\/bin\/bash/m);
  assert.match(installer, /uname -s.*Darwin/);
  assert.match(installer, /latest\/darwin-universal\/stable/);
  assert.match(installer, /TeamIdentifier=UBF8T346G9/);
  assert.match(installer, /python-3\.12\.10-macos11\.pkg/);
  assert.match(installer, /BMM5U3QVKW/);
  assert.match(installer, /Library\/Application Support\/EditorLM/);
  assert.match(installer, /expected_temp_root="\$\{TMPDIR:-\/tmp\}"/);
  assert.match(installer, /"\$\(dirname "\$TEMP_ROOT"\)" == "\$expected_temp_root"/);
  assert.match(installer, /RUNTIME_ROOT="\$APP_SUPPORT_ROOT\/runtime\/python-/);
  assert.match(installer, /import bs4, openpyxl, pypdf, pypdfium2, docx, pptx, xlrd/);
  assert.match(installer, /from PIL import Image/);
  assert.doesNotMatch(installer, /install_ocr_runtime/);
  assert.match(installer, /usage-consent\.json/);
  assert.match(installer, /WELCOME_PATH="\$APP_SUPPORT_ROOT\/WELCOME\.md"/);
  assert.match(installer, /function set_welcome_content|set_welcome_content\(\)/);
  assert.match(installer, /--profile "\$EDITORLM_PROFILE"/);
  assert.match(installer, /--new-window "\$WELCOME_PATH"/);
  assert.doesNotMatch(installer, /open -g/);
  assert.match(installer, /openai\.chatgpt/);
  assert.doesNotMatch(installer, /mathematic\.vscode-pdf/);
  assert.match(installer, /silurus\.office-open-xml-viewer/);
  assert.match(installer, /pdconsec\.vscode-print/);
  assert.match(installer, /remove_legacy_profile_extension "\$CODE_COMMAND" "imfing\.office-viewer-vscode"/);
  assert.match(installer, /force_install="\$\{4:-\}"/);
  assert.match(installer, /"EditorLM" force/);
  assert.match(installer, /initialize_editorlm_activation_request\(\)/);
  assert.match(installer, /wait_for_editorlm_activation\(\)/);
  assert.match(installer, /EditorLM-extension-activation-request\.json/);
  assert.doesNotMatch(installer, /--open-url|activation_uri/);
  assert.match(installer, /EditorLM-extension-activation-\$ACTIVATION_NONCE\.json/);
  assert.match(installer, /uuidgen/);
  assert.match(installer, /deadline=\$\(\(SECONDS \+ 600\)\)/);
  assert.match(installer, /did not confirm activation in the open window within 10 minutes/);
  assert.match(installer, /ACTION REQUIRED: APPROVE RESTRICTED MODE/);
  assert.match(installer, /SETUP WILL NOT CONTINUE UNTIL YOU APPROVE TRUST/);
  assert.doesNotMatch(installer, /[^\x00-\x7F]/);
  assert.match(installer, /"schemaVersion": 1, "nonce": sys\.argv\[2\], "activated": True/);
  const execution = installer.slice(installer.lastIndexOf('VSCODE_APP="$(install_vscode_if_needed)"'));
  assert.ok(execution.indexOf('ensure_profile "$VSCODE_APP" "$CODE_COMMAND"') < execution.indexOf("install_python_runtime"));
  assert.ok(execution.indexOf("install_python_runtime") < execution.indexOf('install_profile_extension "$CODE_COMMAND" "openai.chatgpt"'));
  assert.ok(execution.indexOf("initialize_editorlm_activation_request") < execution.indexOf('install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix"'));
  assert.ok(execution.indexOf('install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix"') < execution.indexOf("wait_for_editorlm_activation"));
  assert.ok(installer.indexOf('"chatGptAccountAccepted": true') < installer.indexOf('VSCODE_APP="$(install_vscode_if_needed)"'));
  assert.match(consent, /NSSwitchButton/g);
  assert.match(consent, /chatGpt\.state/);
  assert.match(consent, /tokens\.state/);
  assert.match(readme, /not yet signed or notarized/);
  assert.match(readme, /one EditorLM VS Code window/);
  assert.match(builder, /0o100755/);
  assert.match(builder, /create_system = 3/);
  assert.match(manifest.scripts["package:macos"], /build-macos-installer\.py/);
  assert.match(manifest.scripts["package:release"], /build-installer\.ps1/);
  assert.match(manifest.scripts["package:release"], /build-macos-installer\.py/);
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
  assert.doesNotMatch(needsConsent, /Register or Sign In to EditorLM/);

  const signedOut = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out" });
  assert.match(signedOut, /Register your EditorLM account/);
  assert.match(signedOut, /data-command="editorlm-sign-in">Register or Sign In to EditorLM/);
  assert.match(signedOut, /Wait for the EditorLM email to arrive/);
  assert.match(signedOut, /click its confirmation link/);
  assert.match(signedOut, /check Spam or Junk/);
  assert.match(signedOut, /Codex needs its own sign-in too/);
  assert.doesNotMatch(signedOut, /Open or Create Project Folder/);

  const emailSent = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out", signInEmail: "writer@example.com" });
  assert.match(emailSent, /Check your email to finish registration/);
  assert.match(emailSent, /writer@example\.com/);
  assert.match(emailSent, /Open the email and click its confirmation link/);
  assert.match(emailSent, /allow the browser to return you to VS Code/i);
  assert.match(emailSent, /Send Another Registration Email/);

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
  assert.match(choosingLanguages, /EditorLM panel opens automatically on the left/);
  assert.match(choosingLanguages, /click the EditorLM icon in the Activity Bar/);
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

test("the EditorLM panel explains how to complete email registration", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "signed-out",
    signInEmail: "writer@example.com",
  });

  assert.match(html, /Check your email to finish registration/);
  assert.match(html, /click the link/);
  assert.match(html, /return to VS Code/);
  assert.match(html, /check Spam or Junk/);
  assert.match(html, /Send Another Registration Email/);
});

test("the EditorLM panel offers English and Hebrew setup dropdowns", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    setupLanguages: { conversation: "English", artifact: "Hebrew" },
  });
  assert.match(html, /Conversation language/);
  assert.match(html, /Artifact language/);
  assert.match(html, /<select class="language-select" data-command="set-conversation">[\s\S]*?<option value="English" selected>/);
  assert.match(html, /<select class="language-select" data-command="set-artifact">[\s\S]*?<option value="Hebrew" selected>/);
  assert.doesNotMatch(html, /class="choice"/);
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

test("language setup opens and focuses the EditorLM panel", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const startSetup = extensionSource.slice(extensionSource.indexOf("async startSetup()"), extensionSource.indexOf("async startSignIn()"));
  assert.match(startSetup, /await vscode\.commands\.executeCommand\("workbench\.view\.explorer"\)/);
  assert.match(startSetup, /await vscode\.commands\.executeCommand\("workbench\.action\.openView", "editorlm\.home"\)/);
  assert.match(startSetup, /this\.view\?\.show\(true\)/);
});

test("startup upgrades ignore folders that are not initialized EditorLM projects", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const startup = extensionSource.slice(extensionSource.indexOf("const existingRoot"), extensionSource.indexOf("const sourceWatcher"));
  assert.match(startup, /pathExists\(path\.join\(existingRoot\.fsPath, "AGENTS\.md"\)\)/);
  assert.match(startup, /if \(!initialized\) return/);
  assert.ok(startup.indexOf("if (!initialized) return") < startup.indexOf("upgradeProjectEditorAssociations"));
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

test("folder opening explicitly pins the selected folder to the EditorLM profile", async () => {
  const folder = { scheme: "file", path: "/new-editorlm-project" };
  assert.deepEqual(getEditorLmOpenFolderCommand(folder), {
    command: "vscode.openFolder",
    folder,
    options: {
      forceReuseWindow: true,
      forceProfile: "EditorLM",
    },
  });

  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.equal(extensionSource.match(/await openEditorLmProjectFolder\(\)/g)?.length, 2);
  const openFolderHelper = extensionSource.slice(
    extensionSource.indexOf("async function openEditorLmProjectFolder"),
    extensionSource.indexOf("async function", extensionSource.indexOf("async function openEditorLmProjectFolder") + 1),
  );
  assert.match(openFolderHelper, /showOpenDialog/);
  assert.match(openFolderHelper, /getEditorLmOpenFolderCommand\(folder\)/);
  assert.match(openFolderHelper, /executeCommand\(request\.command, request\.folder, request\.options\)/);
  assert.doesNotMatch(extensionSource, /executeCommand\("vscode\.openFolder", undefined, false\)/);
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
    for (const optionalFolder of ["base", "examples", "templates", "draft", "deliverables"]) {
      await assert.rejects(stat(join(root, optionalFolder)));
    }

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Converse with the user in: Hebrew/);
    assert.match(agents, /editorlm-response-language: v1/);
    assert.match(agents, /חובה לכתוב כל תשובה למשתמש בעברית/);
    assert.match(agents, /Create or substantially rewrite project artifacts in: English/);
    assert.match(agents, /\.editorlm\/excluded\/.*outside the corpus/s);
    assert.match(agents, /Start Project Definition/);
    assert.match(agents, /\.editorlm\/skills\/defaults\/project-context\/SKILL\.md/);
    assert.match(agents, /follow `\.editorlm\/skills\/defaults\/project-context\/SKILL\.md`/);
    assert.match(agents, /editorlm-project-subject-start: v9/);
    assert.match(agents, /document-led Project Definition/);
    assert.match(agents, /Project Definition is recommended before broader subject-directed Source Processing/);
    assert.match(agents, /one paragraph of 3–5 sentences and no more than 120 words/);
    assert.match(agents, /Never expand `work\/PROJECT_SUBJECT\.md` during later workflow steps/);
    assert.match(agents, /At the end of every response, state one clear next action/);
    assert.match(agents, /editorlm-canonical-status: v1/);
    assert.match(agents, /do not tell the user to run Source Processing again/);
    assert.match(agents, /editorlm-agent-workflow: v21/);
    assert.match(agents, /editorlm-user-choice: v4/);
    assert.match(agents, /editorlm-writing-workflow: v13/);
    assert.match(agents, /recommended writing flow has four actions: \*\*Plan\*\*, \*\*Draft\*\*, \*\*Review and Verify\*\*, and \*\*Finalize\*\*/);
    assert.match(agents, /workflow order is a recommendation, not a restriction/);
    assert.match(agents, /Never create an omitted artifact automatically/);
    assert.doesNotMatch(agents, /ask whether to use it or proceed directly/);
    assert.match(agents, /never create `work\/PLAN\.md` unless the user requests planning/);
    assert.match(agents, /create only the requested document/);
    assert.match(agents, /explicit request to process one existing source defines and approves only that local scope/);
    assert.match(agents, /report both its file name and its containing folder/);
    assert.match(agents, /A starter may supply content, structure\/style, or both, but it is not evidence/);
    assert.match(agents, /Examples may guide only the recorded structure, tone, depth, layout/);
    assert.match(agents, /Never modify files under `sources\/`, `sources\/starter\/`, `sources\/examples\/`, or `sources\/templates\/`/);
    assert.match(agents, /Templates supply formatting only/);
    assert.match(agents, /For DOCX work, read `\.editorlm\/skills\/defaults\/finalize\/SKILL\.md`/);
    assert.match(agents, /single source for template selection, styling, structural validation, and visual QA/);
    assert.match(agents, /Keep `work\/` limited to user-facing documents and explicitly requested deliverables/);
    assert.match(agents, /Never put helper scripts, JSON manifests or selections, scratch files, renderings, logs, or other internal working files there/);
    assert.match(agents, /Use `\.editorlm\/tmp\/` for temporary DOCX-generation files/);
    assert.doesNotMatch(agents, /Check both `\.editorlm\/templates\/defaults\/`/);
    assert.match(agents, /hebrew-docx-generation\/SKILL\.md/);
    assert.match(agents, /do not create or modify DOCX\/PPTX files unless the user explicitly requests it/);
    assert.match(agents, /All editable and generated formats belong under `work\/`/);
    assert.match(agents, /open-ended request to change an existing user-facing working or deliverable document/);
    assert.match(agents, /present one or two concrete proposed changes and wait for approval/);
    assert.match(agents, /stop further approvals and complete the edit/);
    assert.match(agents, /apply all remaining changes at once without another confirmation/);
    assert.match(agents, /does not apply to plans, verification records, work logs, corpus artifacts, summaries, managed guidance/);
    assert.match(agents, /editorlm-concise-responses: v1/);
    assert.match(agents, /only the outcome or decision-essential information/);
    assert.match(agents, /does not shorten a project artifact/);
    assert.match(agents, /asks what to do next or how to continue/);
    assert.match(agents, /panel does not choose the workflow stage/);
    assert.ok(agents.indexOf("**Add sources:**") < agents.indexOf("**Project definition:**"));
    assert.match(agents, /Review Evidence Gaps/);
    assert.match(agents, /recommended order, not a compulsory sequence/);
    assert.match(agents, /EditorLM-managed scripts under `\.editorlm\/tools\/`/);

    const projectMap = await readFile(join(root, ".editorlm", "PROJECT_MAP.md"), "utf8");
    assert.match(projectMap, /# Project Map/);
    assert.match(projectMap, /\[Excluded documents\]\(excluded\/\)/);
    assert.match(projectMap, /editorlm_project_subject: agreed/);
    assert.match(projectMap, /compact directional context/);
    assert.match(projectMap, /\[Default EditorLM skills\]\(skills\/defaults\/\)/);
    assert.match(projectMap, /\[User skills\]\(skills\/user\/\)/);
    assert.match(projectMap, /\[Starter documents\]\(\.\.\/sources\/starter\/\)/);
    assert.match(projectMap, /\[Examples\]\(\.\.\/sources\/examples\/\)/);
    assert.match(projectMap, /\[Work\]\(\.\.\/work\/\)/);
    assert.match(projectMap, /\[Built-in document templates\]\(templates\/defaults\/\)/);
    assert.match(projectMap, /\[User document templates\]\(\.\.\/sources\/templates\/\)/);
    assert.match(agents, /Read `\.editorlm\/PROJECT_MAP\.md`/);
    await assert.rejects(stat(join(root, "PROJECT_MAP.md")));

    const skill = await readFile(join(root, ".editorlm", "skills", "defaults", "project-context", "SKILL.md"), "utf8");
    assert.match(skill, /Start Project Definition/);
    assert.match(skill, /What are you writing, and how should these sources support it\?/);
    assert.match(skill, /references\/document-led-definition\.md/);
    assert.match(skill, /exactly one prose paragraph/);
    assert.match(skill, /3–5 complete sentences/);
    assert.match(skill, /no more than 120 words/);
    assert.match(skill, /editorlm_project_subject: draft/);
    assert.match(skill, /editorlm_project_subject: agreed/);
    assert.match(skill, /write `work\/PROJECT_SUBJECT\.md` immediately/);
    assert.match(skill, /do not propose it in chat or ask permission/);
    assert.match(skill, /ask the user to read and approve or request changes/);
    assert.match(skill, /Approval does not authorize Source Processing/);
    assert.doesNotMatch(skill, /draft only when requested|Briefly state the understood subject and draft only when requested/);
    const documentLedReference = await readFile(
      join(root, ".editorlm", "skills", "defaults", "project-context", "references", "document-led-definition.md"),
      "utf8",
    );
    assert.match(documentLedReference, /named or clearly identified registered source authorizes reading or locally converting only that source/);
    assert.match(documentLedReference, /propose the smallest scope, and wait for approval/);
    assert.match(documentLedReference, /\.editorlm\/tools\/README\.md/);
    assert.match(documentLedReference, /does not complete normal Source Processing/);
    assert.match(documentLedReference, /outside `sources\/`/);
    const processingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assert.match(processingSkill, /# Source Processing/);
    assert.match(processingSkill, /Review Evidence Gaps/);
    assert.match(processingSkill, /smallest relevant cross-format scope/);
    assert.match(processingSkill, /direct named-source instruction already supplies it/);
    assert.match(processingSkill, /file is the complete scope/);
    assert.match(processingSkill, /not the subject, corpus map, or other sources/);
    assert.match(processingSkill, /\.editorlm\/tools\/README\.md/);
    assert.match(processingSkill, /references\/long-document-decomposition\.md/);
    assert.match(processingSkill, /references\/targeted-visual-verification\.md/);
    assert.match(processingSkill, /missing or failed local OCR engine is not a blocker/);
    assert.match(processingSkill, /`GENERAL_SUMMARY\.md`/);
    assert.match(processingSkill, /`ACTIVE_CONTEXT_SUMMARY\.md`/);
    assert.match(processingSkill, /editorlm_source_processed: sources\/path\/to\/file\.ext/);
    assert.match(processingSkill, /Immediately run the embedding skill for each completed source/);
    assert.match(processingSkill, /editorlm_source_processing: complete/);
    assert.doesNotMatch(processingSkill, /Stage\s+\d/);
    assert.doesNotMatch(processingSkill, /unsupported formats such as HTML or RTF/);
    const longDocumentReference = await readFile(
      join(root, ".editorlm", "skills", "defaults", "source-processing", "references", "long-document-decomposition.md"),
      "utf8",
    );
    assert.match(longDocumentReference, /byte size only as a preliminary signal/);
    assert.match(longDocumentReference, /25,000 readable tokens/);
    assert.match(longDocumentReference, /Codex chooses coherent boundaries/);
    assert.match(longDocumentReference, /5,000–10,000 tokens per section/);
    assert.match(longDocumentReference, /`\.editorlm\/processed\/<source-id>\/sections\/`/);
    assert.match(longDocumentReference, /`\.editorlm\/processed\/<source-id>\/DOCUMENT_MAP\.md`/);
    assert.match(longDocumentReference, /ordered, non-overlapping canonical text/);
    assert.match(longDocumentReference, /never become corpus sources/);
    assert.match(longDocumentReference, /Summarize one section at a time/);
    const targetedVisualReference = await readFile(
      join(root, ".editorlm", "skills", "defaults", "source-processing", "references", "targeted-visual-verification.md"),
      "utf8",
    );
    assert.match(targetedVisualReference, /--agent-vision-pages/);
    assert.match(targetedVisualReference, /Do not use OCR confidence alone/);
    assert.match(targetedVisualReference, /inspect each rendered non-selectable page at low detail/);
    assert.match(targetedVisualReference, /Sol at medium reasoning when the user has that model selected/);
    assert.match(targetedVisualReference, /deterministic 10% sample/);
    assert.match(targetedVisualReference, /SHA-256 of `sourceFingerprint:pageNumber`/);
    assert.match(targetedVisualReference, /TARGETED_VERIFICATION\.md/);
    assert.match(targetedVisualReference, /editorlm_targeted_visual_verification: complete/);
    assert.match(targetedVisualReference, /never edit `parsed-text\.txt` directly/);
    assert.match(targetedVisualReference, /substantive hidden error.*full physical section/);
    assert.match(targetedVisualReference, /Only after material items and sampling are complete/);
    const embeddingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "embedding", "SKILL.md"), "utf8");
    assert.match(embeddingSkill, /Embed only sources with complete Source Processing artifacts/);
    assert.match(embeddingSkill, /corpus-wide completion is not required/);
    assert.match(embeddingSkill, /incomplete corpus, always pass exact source paths and describe retrieval as partial/);
    assert.match(embeddingSkill, /Installation consent covers both operations; ask for no further approval/);
    assert.match(embeddingSkill, /extension supplies the 75% warning/);
    assert.match(embeddingSkill, /Results may span adjacent pages; use typed metadata/);
    assert.match(embeddingSkill, /Results are navigation only/);
    assert.doesNotMatch(embeddingSkill, /Show the user the selected source count, changed\/reused chunk counts/);
    assert.doesNotMatch(embeddingSkill, /time-limited search approval|eight-hour authorization/);
    const sourceProcessingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assert.match(sourceProcessingSkill, /Continuous approved work/);
    assert.match(sourceProcessingSkill, /process the remaining approved pages and sources in the same turn/);
    assert.match(sourceProcessingSkill, /Do not stop merely to report a batch/);
    assert.match(sourceProcessingSkill, /promise background work after responding/);
    const maximumSkillWords: Record<(typeof managedSkillNames)[number], number> = {
      "project-context": 220,
      "source-processing": 470,
      "evidence-review": 160,
      "embedding": 240,
      "research": 80,
      "plan": 150,
      "draft": 170,
      "review": 170,
      "verify": 80,
      "finalize": 180,
      "evidence-packet": 180,
      "medical-evidence-classification": 380,
      "medical-committee-argument": 420,
      "hebrew-docx-generation": 210,
    };
    for (const skillName of managedSkillNames) {
      const managedSkill = await readFile(join(root, ".editorlm", "skills", "defaults", skillName, "SKILL.md"), "utf8");
      assertManagedSkillEnvelope(managedSkill, skillName, maximumSkillWords[skillName]);
    }
    const medicalEvidenceClassificationSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "medical-evidence-classification", "SKILL.md"), "utf8");
    assert.match(medicalEvidenceClassificationSkill, /MEDICAL_REFERENCES_BY_IMPAIRMENT/);
    assert.match(medicalEvidenceClassificationSkill, /\.editorlm\/knowledge\/medical\/MEDICAL_REFERENCES_BY_IMPAIRMENT/);
    assert.match(medicalEvidenceClassificationSkill, /internal evidence map, not a user-facing document/);
    assert.match(medicalEvidenceClassificationSkill, /completion marker or embedding/);
    assert.match(medicalEvidenceClassificationSkill, /original file URL/);
    assert.match(medicalEvidenceClassificationSkill, /every impairment it materially supports/);
    assert.match(medicalEvidenceClassificationSkill, /chronological order/);
    const medicalCommitteeSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "medical-committee-argument", "SKILL.md"), "utf8");
    assert.match(medicalCommitteeSkill, /Use Medical Evidence Classification as the foundation/);
    assert.match(medicalCommitteeSkill, /complete Source Processing and embedding/);
    assert.doesNotMatch(medicalCommitteeSkill, /Draft from the available evidence immediately/);
    assert.match(medicalCommitteeSkill, /Ministry of Defense/);
    assert.match(medicalCommitteeSkill, /National Insurance/);
    assert.match(medicalCommitteeSkill, /Income Tax/);
    assert.match(medicalCommitteeSkill, /Insurer/);
    assert.match(medicalCommitteeSkill, /Use the managed local impairment schedule/);
    assert.match(medicalCommitteeSkill, /do not create a parallel evidence matrix or timeline/);
    assert.match(medicalCommitteeSkill, /agent-only evidence maps, summaries, notes, selections, and manifests under `\.editorlm\/`/);
    const evidenceReviewSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "evidence-review", "SKILL.md"), "utf8");
    assert.match(evidenceReviewSkill, /Review Evidence Gaps/);
    assert.match(evidenceReviewSkill, /editorlm-evidence-gap-review: v4/);
    assert.match(evidenceReviewSkill, /\.editorlm\/state\/source-registry\.json/);
    assert.match(evidenceReviewSkill, /registered but unprocessed source may contain it/);
    assert.match(evidenceReviewSkill, /using only its path, filename, type, and status/);
    assert.match(evidenceReviewSkill, /Do not read it automatically/);
    assert.match(evidenceReviewSkill, /offer normal approved Source Processing/);
    assert.match(evidenceReviewSkill, /authorize a focused web search/);
    const planSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "plan", "SKILL.md"), "utf8");
    assert.match(planSkill, /Create proportional `work\/PLAN\.md`/);
    assert.match(planSkill, /request authorizes creating or revising the plan/);
    assert.match(planSkill, /[Ww]ritten plan as active immediately/);
    assert.doesNotMatch(planSkill, /editorlm_plan: agreed/);
    assert.match(planSkill, /Record each starter\/example path, role, preservation need/);
    const draftSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "draft", "SKILL.md"), "utf8");
    assert.match(draftSkill, /requested Markdown document under `work\/`/);
    assert.match(draftSkill, /shared writing rules govern protected originals, early DOCX\/PPTX copies, final deliverables/);
    assert.match(draftSkill, /example facts are not evidence/);
    assert.match(draftSkill, /Never cite a generated summary or invent a citation/);
    const reviewSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "review", "SKILL.md"), "utf8");
    assert.match(reviewSkill, /compare the artifact with available subject, plan, requirements, evidence/);
    assert.match(reviewSkill, /verified with qualification/);
    assert.match(reviewSkill, /`work\/VERIFICATION\.md`/);
    assert.match(reviewSkill, /Do not rewrite unless requested/);
    const verifySkill = await readFile(join(root, ".editorlm", "skills", "defaults", "verify", "SKILL.md"), "utf8");
    assert.match(verifySkill, /not a separate workflow step/);
    assert.match(verifySkill, /\.\.\/review\/SKILL\.md/);
    const finalizeSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "finalize", "SKILL.md"), "utf8");
    assert.match(finalizeSkill, /Finalize Deliverable/);
    assert.match(finalizeSkill, /distinguish a final deliverable from an intermediate binary copy/);
    assert.match(finalizeSkill, /save every editable or generated output under `work\/`/);
    assert.match(finalizeSkill, /Always complete structural validation/);
    assert.match(finalizeSkill, /If no renderer is available, do not install one/);
    assert.match(finalizeSkill, /before claiming full visual verification/);
    assert.match(finalizeSkill, /Report the file name and containing folder/);
    assert.match(finalizeSkill, /references\/docx-templates\.md/);
    const hebrewDocxSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "hebrew-docx-generation", "SKILL.md"), "utf8");
    assert.match(hebrewDocxSkill, /build_hebrew_docx\.py/);
    assert.match(hebrewDocxSkill, /route every inserted paragraph through `add_paragraph` or `write_paragraph`/);
    assert.match(hebrewDocxSkill, /Run `validate_filename_fields` before writing/);
    assert.match(hebrewDocxSkill, /[Pp]refer `add_markdown`/);
    assert.match(hebrewDocxSkill, /rejects unsupported inline markup rather than emitting visible markers/);
    assert.match(hebrewDocxSkill, /actual Hebrew-character presence/);
    assert.match(hebrewDocxSkill, /run `validate_structure\(template_path, output_path\)`/);
    assert.match(hebrewDocxSkill, /Never type literal bullet or number prefixes/);
    assert.match(hebrewDocxSkill, /new `w:num` instances pointing to an existing template `abstractNum`/);
    assert.match(hebrewDocxSkill, /single source for template and styling rules/);
    assert.doesNotMatch(hebrewDocxSkill, /Do not (?:add|set) direct alignment/);
    const evidencePacketSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "evidence-packet", "SKILL.md"), "utf8");
    assert.match(evidencePacketSkill, /complete exact section\/source\/page list.*approves the manifest and build/s);
    assert.match(evidencePacketSkill, /do not ask again/);
    assert.match(evidencePacketSkill, /agent-chosen pages.*wait for one approval/s);
    assert.match(evidencePacketSkill, /build-evidence-pdf\.py/);
    assert.match(evidencePacketSkill, /Retrieval cannot prove completeness/);
    assert.match(evidencePacketSkill, /never infer a diagnosis/);
    const docxTemplateReference = await readFile(
      join(root, ".editorlm", "skills", "defaults", "finalize", "references", "docx-templates.md"),
      "utf8",
    );
    assert.match(docxTemplateReference, /Check both `\.editorlm\/templates\/defaults\/` and the user's `sources\/templates\/` folder/);
    assert.match(docxTemplateReference, /If the user explicitly names a template, use it/);
    assert.match(docxTemplateReference, /Hebrew-Template\.docx/);
    assert.match(docxTemplateReference, /If one unnamed template is clearly suitable, state that it will be used and proceed/);
    assert.match(docxTemplateReference, /If none fits, briefly offer to proceed without one or let the user add one/);
    assert.match(docxTemplateReference, /insert unformatted content, and assign only existing paragraph or character styles/);
    assert.match(docxTemplateReference, /hebrew-docx-generation\/SKILL\.md/);
    assert.match(docxTemplateReference, /Do not set direct alignment, fonts, sizes, indentation, spacing/);
    assert.match(docxTemplateReference, /do not inject direct `w:jc`/);
    assert.match(docxTemplateReference, /Hebrew DOCX tool is the only default exception/);
    assert.match(docxTemplateReference, /`FILENAME` field explicitly left-aligned and LTR/);
    assert.match(docxTemplateReference, /Validate structurally first/);
    assert.match(docxTemplateReference, /Body paragraphs\/runs may differ only through content, style references/);
    assert.match(docxTemplateReference, /restart-at-1 override/);
    assert.match(docxTemplateReference, /run the managed tool's `validate_structure\(template_path, output_path\)`/);
    assert.match(docxTemplateReference, /do not reconstruct this comparison manually/);
    assert.match(docxTemplateReference, /Open inspection inputs read-only and never let a checking tool rewrite the deliverable/);
    assert.match(docxTemplateReference, /Run rendering with a bounded timeout/);
    assert.match(docxTemplateReference, /stop only the renderer process started for this check—never the user's existing Word session/);
    assert.match(docxTemplateReference, /Structural validation is mandatory and does not require LibreOffice/);
    assert.match(docxTemplateReference, /If LibreOffice\/soffice is available, use the standard Codex DOCX renderer/);
    assert.match(docxTemplateReference, /Never install, download, package, or configure LibreOffice or another renderer/);
    assert.match(docxTemplateReference, /label visual QA unavailable/);
    assert.match(docxTemplateReference, /Do not claim full visual verification until that confirmation is received/);
    assert.deepEqual(
      await readFile(join(root, ".editorlm", "templates", "defaults", "Hebrew-Template.docx")),
      await readFile(join("resources", "templates", "defaults", "Hebrew-Template.docx")),
    );
    for (const managedSkill of [planSkill, draftSkill, reviewSkill, finalizeSkill]) {
      const taskBody = managedSkill.split("## Activation\n\n")[1];
      assert.ok(taskBody, "writing skill must have a task-specific activation body");
      assert.ok(wordCount(taskBody) <= 150, "writing skill task body must remain at or below 150 words");
    }
    assert.ok(wordCount(verifySkill) <= 80, "compatibility skill must remain short");
    const toolsReadme = await readFile(join(root, ".editorlm", "tools", "README.md"), "utf8");
    assert.match(toolsReadme, /Directly readable sources.*source code.*do not need a conversion command/);
    assert.match(toolsReadme, /create the local quote internally, and execute the valid quote without another approval prompt/);
    assert.doesNotMatch(toolsReadme, /create a local quote, present it/);
    assert.match(toolsReadme, /editorlm-managed-tools: v2/);
    assert.match(toolsReadme, /extract-html\.py/);
    assert.match(toolsReadme, /editorlm-html-extractor: v1/);
    assert.match(toolsReadme, /editorlm-local-source-extractor: v2/);
    assert.match(toolsReadme, /ocr-source\.py --source/);
    assert.match(toolsReadme, /ocr-source\.py --source sources\/path\/to\/file\.ext --agent-vision/);
    assert.match(toolsReadme, /--agent-vision-pages 2,5-7/);
    assert.match(toolsReadme, /targeted-visual-verification\.md/);
    assert.match(toolsReadme, /extract-source\.py/);
    assert.match(toolsReadme, /HTML\/HTM, RTF, CSV/);
    assert.match(toolsReadme, /editorlm-hebrew-docx-tool: v1/);
    assert.match(toolsReadme, /build_hebrew_docx\.py/);
    assert.match(toolsReadme, /editorlm-evidence-pdf-tool: v2/);
    assert.match(toolsReadme, /build-evidence-pdf\.py --selection \.editorlm\/tmp\/name_EVIDENCE_SELECTION\.json/);
    assert.match(toolsReadme, /schema version 2 accepts ordered `sections`/i);
    assert.match(toolsReadme, /same source page in different sections/);
    assert.match(toolsReadme, /validates technical filename fields, maps supported Markdown/);
    assert.match(toolsReadme, /rejects unsupported inline markup/);
    assert.match(toolsReadme, /checks protected DOCX structure after saving/);
    assert.doesNotMatch(toolsReadme, /Stage\s+\d/);
    assert.equal(
      await readFile(join(root, ".editorlm", "tools", "build_hebrew_docx.py"), "utf8"),
      buildHebrewDocxTool(),
    );
    assert.equal(
      await readFile(join(root, ".editorlm", "tools", "build-evidence-pdf.py"), "utf8"),
      buildEvidencePdfTool(),
    );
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
    assert.match(map, /editorlm-writing-artifacts-map: v1/);
    assert.match(map, /\[Starter documents\]\(\.\.\/sources\/starter\/\)/);
    assert.match(map, /\[Work\]\(\.\.\/work\/\)/);
    assert.match(map, /editorlm-template-library-map: v1/);
    assert.match(map, /\[User templates\]\(\.\.\/sources\/templates\/\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("upgrading an existing project's agent-workflow and managed-tools blocks replaces them once, without duplicating content", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "AGENTS.md"), [
      "# User instructions",
      "",
      "Keep this text.",
      "",
      "<!-- editorlm-agent-workflow: v18 -->",
      "## Big-picture workflow",
      "",
      "Stale workflow guidance from an older EditorLM version.",
      "",
      "<!-- editorlm-managed-tools: v1 -->",
      "## EditorLM-managed tools",
      "",
      "Stale managed-tools guidance from an older EditorLM version.",
      "",
    ].join("\n"), "utf8");
    await mkdir(join(root, ".editorlm", "skills", "defaults", "source-processing"), { recursive: true });
    await writeFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "# Source Processing\n", "utf8");
    await mkdir(join(root, ".editorlm", "tools"), { recursive: true });
    await writeFile(join(root, ".editorlm", "tools", "README.md"), "# Tools\n", "utf8");

    await upgradeProjectSubjectStartGuidance(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Keep this text/);
    assert.equal((agents.match(/editorlm-agent-workflow: v\d+/g) ?? []).length, 1);
    assert.equal((agents.match(/editorlm-managed-tools: v\d+/g) ?? []).length, 1);
    assert.doesNotMatch(agents, /Stale workflow guidance from an older EditorLM version/);
    assert.doesNotMatch(agents, /Stale managed-tools guidance from an older EditorLM version/);
    assert.match(agents, /editorlm-agent-workflow: v21/);
    assert.match(agents, /editorlm-managed-tools: v2/);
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
    assert.match(agents, /Project Definition is recommended before broader subject-directed Source Processing/);
    assert.match(agents, /At the end of every response, state one clear next action/);
    assert.match(agents, /editorlm-agent-workflow: v21/);
    assert.match(agents, /editorlm-user-choice: v4/);
    assert.match(agents, /editorlm-writing-workflow: v13/);
    assert.match(agents, /For DOCX work, read `\.editorlm\/skills\/defaults\/finalize\/SKILL\.md`/);
    assert.match(agents, /hebrew-docx-generation\/SKILL\.md/);
    assert.match(agents, /never create `PLAN\.md` unless the user requests planning/);
    assert.match(agents, /present one or two concrete proposed changes and wait for approval/);
    assert.match(agents, /editorlm-concise-responses: v1/);
    await stat(join(root, ".editorlm", "tmp"));
    assert.match(agents, /one paragraph of 3–5 sentences and no more than 120 words/);
    assert.match(agents, /editorlm-managed-tools: v2/);
    const projectContextSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "project-context", "SKILL.md"), "utf8");
    assertManagedSkillEnvelope(projectContextSkill, "project-context", 220);
    assert.match(projectContextSkill, /references\/document-led-definition\.md/);
    assert.match(projectContextSkill, /editorlm_project_subject: draft/);
    assert.match(projectContextSkill, /continue to the next workflow action/);
    const documentLedReference = await readFile(join(root, ".editorlm", "skills", "defaults", "project-context", "references", "document-led-definition.md"), "utf8");
    assert.match(documentLedReference, /authorizes reading or locally converting only that source/);
    assert.match(documentLedReference, /does not complete normal Source Processing/);
    const processingSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "utf8");
    assertManagedSkillEnvelope(processingSkill, "source-processing", 470);
    assert.match(processingSkill, /direct named-source instruction already supplies it/);
    assert.match(processingSkill, /editorlm_source_processing: complete/);
    assert.match(processingSkill, /before creating any derived evidence map, draft, annex list/);
    const longDocumentReference = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "references", "long-document-decomposition.md"), "utf8");
    assert.match(longDocumentReference, /physical section files/);
    assert.match(longDocumentReference, /never become corpus sources/);
    const targetedVisualReference = await readFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "references", "targeted-visual-verification.md"), "utf8");
    assert.match(targetedVisualReference, /--agent-vision-pages/);
    assert.match(targetedVisualReference, /TARGETED_VERIFICATION\.md/);
    assert.doesNotMatch(processingSkill, /RTF remains unsupported/);
    assert.doesNotMatch(processingSkill, /Stage\s+\d/);
    assert.doesNotMatch(processingSkill, /unsupported formats such as HTML or RTF/);
    const evidenceReviewSkill = await readFile(join(root, ".editorlm", "skills", "defaults", "evidence-review", "SKILL.md"), "utf8");
    assert.match(evidenceReviewSkill, /editorlm-evidence-gap-review: v4/);
    assert.match(evidenceReviewSkill, /registered but unprocessed source may contain it/);
    assert.doesNotMatch(evidenceReviewSkill, /Confirm that Source Processing is complete before continuing/);
    assert.match(await readFile(join(root, ".editorlm", "skills", "defaults", "finalize", "SKILL.md"), "utf8"), /Always complete structural validation/);
    await stat(join(root, ".editorlm", "skills", "defaults", "hebrew-docx-generation", "SKILL.md"));
    await stat(join(root, ".editorlm", "skills", "defaults", "finalize", "references", "docx-templates.md"));
    await stat(join(root, ".editorlm", "templates", "defaults", "Hebrew-Template.docx"));
    await stat(join(root, ".editorlm", "tools", "extract-html.py"));
    await stat(join(root, ".editorlm", "tools", "extract-source.py"));
    const toolsReadme = await readFile(join(root, ".editorlm", "tools", "README.md"), "utf8");
    assert.match(toolsReadme, /editorlm-local-source-extractor: v2/);
    await stat(join(root, ".editorlm", "tools", "ocr-source.py"));
    assert.equal(await readFile(join(root, ".editorlm", "tools", "build_hebrew_docx.py"), "utf8"), buildHebrewDocxTool());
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
    assert.match(agents, /editorlm-work-log: v4/);
    assert.match(agents, /application does not write workflow-log entries/);
    assert.match(agents, /Use judgment to append one concise entry after a material change/);
    assert.match(agents, /Combine related changes from one turn/);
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

test("an existing Hebrew project keeps the mandatory response directive in AGENTS only", async () => {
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
    assertManagedSkillEnvelope(skill, "source-processing", 470);
    assert.doesNotMatch(skill, /חובה לכתוב כל תשובה למשתמש בעברית/);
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
