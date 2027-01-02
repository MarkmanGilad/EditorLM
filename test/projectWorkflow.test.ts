import { guidanceCodeModeHint } from "../src/shared/guidanceDelivery.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { submitFixturePageReview, fixtureSourceBinding } from "./projectFixture.js";
import { capabilityMapSection, readProjectCapabilities, writeProjectCapabilities } from "../src/capabilities/projectState.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { runInNewContext } from "node:vm";

import {
  defaultProjectFolders,
  getPrimaryInitializationAction,
} from "../src/core/projectWorkflow.js";
import { getEditorLmOpenFolderCommand } from "../src/core/editorLmProfile.js";
import {
  initializeProject as initializeProjectShell,
  migrateProjectMapName,
  restoreEditorLmWorkflowDefaults,
  upgradeProjectEditorAssociations,
  refreshManagedProjectShell,
} from "../src/project/projectInitializer.js";
import { renderManagedAsset, refreshManagedTools } from "../src/project/projectAssets.js";
import { editorLmFileExclusionKeys } from "../src/project/projectFileVisibility.js";
import {
  executeProjectStructureMigration,
  planProjectStructureMigration,
} from "../src/project/projectStructureMigration.js";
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
import { ManagedToolService } from "../src/tools/managedToolService.js";

const execFileAsync = promisify(execFile);

const managedPythonAssets = [
  "html_source.py",
  "email_source.py",
  "pdf_source.py",
  "pdf_reader.py",
  "pdf_tables.py",
  "pdf_text.py",
  "pdf_inventory.py",
  "pdf_inventory_contract.py",
  "pdf-inventory-job.py",
  "image_rendering.py",
  "image_ocr.py",
  "docx_source.py",
  "xlsx_source.py",
  "xlsx_inventory_contract.py",
  "extract-source.py",
  "notebook_source.py",
  "pptx_source.py",
  "visual_source_contract.py",
  "source_coverage.py",
  "office_renderer.py",
  "ocr-source.py",
  "render-source-page.py",
  "build-evidence-pdf.py",
  "evidence_pdf.py",
  "finalize-document.py",
  "docx_validation.py",
  "document_validation.py",
  "local_document_links.py",
  "docx_creation.py",
  "finalize-word.py",
  "project_layout.py",
  "registry_state.py",
  "source_state.py",
] as const;

const managedSkillNames = [
  "corpus",
  "source-processing",
  "evidence-assessment",
  "embedding",
  "plan",
  "draft",
  "document-review",
  "finalize",
  "evidence-packet",
  "medical-evidence-classification",
  "medical-committee-argument",
] as const;

async function initializeProject(root: string, languages: Parameters<typeof initializeProjectShell>[1]): Promise<void> {
  await writeProjectCapabilities(root, {
    schemaVersion: 1,
    hosts: ["codex"],
    enabled: {
      "editorlm.core": {
        version: "1.4.2",
        enabledAt: new Date().toISOString(),
        skills: managedSkillNames.filter(name => !name.startsWith("medical-")).map(name => ({ name: `editorlm-${name}`, description: `Test declaration for ${name}.` })),
      },
    },
    pendingReload: false,
  });
  await initializeProjectShell(root, languages);
}

async function adoptManagedTestRouter(root: string): Promise<void> {
  const router = await readFile(join(root, "AGENTS.md"), "utf8");
  await writeProjectCapabilities(root, {
    schemaVersion: 1,
    hosts: ["codex"],
    enabled: { "editorlm.core": { version: "1.4.2", enabledAt: new Date().toISOString(), skills: managedSkillNames.filter(name => !name.startsWith("medical-")).map(name => ({ name: `editorlm-${name}`, description: `Test declaration for ${name}.` })) } },
    pendingReload: false,
  });
  await mkdir(join(root, ".editorlm", "state"), { recursive: true });
  await writeFile(join(root, ".editorlm", "state", "codex-router.sha256"), createHash("sha256").update(router, "utf8").digest("hex"), "utf8");
}

test("managed Python assets install as validated raw bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-managed-python-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const installed: string[] = [];
    for (const fileName of managedPythonAssets) {
      const asset = await readFile(join("resources", "project-shell", "tools", fileName));
      assert.equal(asset.includes(Buffer.from("\r\n")), false, `${fileName} must retain LF line endings`);
      const installedPath = join(root, ".editorlm", "tools", fileName);
      assert.deepEqual(await readFile(installedPath), asset, `${fileName} must be copied as raw bytes`);
      installed.push(installedPath);
    }
    await execFileAsync("python", ["-m", "py_compile", ...installed]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function runSourceExtractor(root: string, source: string, environment?: NodeJS.ProcessEnv): Promise<void> {
  await processBasicTextSource(root, source);
  await execFileAsync("python", [
    join(root, ".editorlm", "tools", "extract-source.py"),
    "--project-root", root,
    "--source", source,
  ], { env: environment });
}

async function createFakePandoc(root: string): Promise<string> {
  const script = join(root, "fake-pandoc.py");
  const launcher = join(root, "fake-pandoc.cmd");
  await writeFile(script, `#!/usr/bin/env python
import html, re, sys
args = sys.argv[1:]
if args == ["--version"]:
    print("pandoc 3.10.2")
    raise SystemExit(0)
source = open(args[0], encoding="utf-8").read()
output = args[args.index("--output") + 1]
if "--to=docx" in args:
    import io, zipfile
    from docx import Document
    # Valid package fixture for subprocess routing, not converter fidelity.
    reference = args[args.index("--reference-doc") + 1]
    buffer = io.BytesIO()
    with zipfile.ZipFile(reference) as template, zipfile.ZipFile(buffer, "w") as package:
        for entry in template.infolist():
            data = template.read(entry.filename)
            if entry.filename == "[Content_Types].xml":
                data = data.replace(b"wordprocessingml.template.main+xml", b"wordprocessingml.document.main+xml")
            package.writestr(entry, data)
    buffer.seek(0)
    document = Document(buffer)
    document.add_paragraph(html.unescape(re.sub(r"<[^>]+>", "", source)))
    document.save(output)
    raise SystemExit(0)
template = open(args[args.index("--template") + 1], encoding="utf-8").read()
title = args[args.index("--metadata") + 1].split("=", 1)[1]
blocks = []
for raw in source.splitlines():
    if not raw.strip(): continue
    if raw.startswith("# "): blocks.append("<h1>" + html.escape(raw[2:]) + "</h1>")
    elif raw.startswith("> "): blocks.append("<blockquote>" + html.escape(raw[2:]) + "</blockquote>")
    else:
        value = html.escape(raw)
        value = re.sub(r"\\[([^]]+)\\]\\((https?://[^ )]+)\\)", r'<a href="\\2">\\1</a>', value)
        blocks.append("<p>" + value + "</p>")
rendered = template.replace("$title$", title).replace("$body$", "\\n".join(blocks))
open(output, "w", encoding="utf-8").write(rendered)
`, "utf8");
  if (process.platform === "win32") {
    const python = (await execFileAsync("python", ["-c","import sys; print(sys.executable)"])).stdout.trim();
    await writeFile(launcher, `@echo off\r\n"${python}" "%~dp0fake-pandoc.py" %*\r\n`, "utf8");
    return launcher;
  }
  await chmod(script, 0o755);
  return script;
}

test("managed finalizer creates HTML only from a Markdown working file", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-finalize-html-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const fakePandoc = await createFakePandoc(root);
    await writeFile(join(root, "work", "brief.md"), "# Brief\n\nA [source](https://example.com).\n", "utf8");
    await execFileAsync("python", [
      join(root, ".editorlm", "tools", "finalize-document.py"),
      "--project-root", root,
      "--source", "work/brief.md",
      "--output", "work/brief.html",
      "--format", "html",
    ], { env: { ...process.env, EDITORLM_PANDOC: fakePandoc } });
    const output = await readFile(join(root, "work", "brief.html"), "utf8");
    assert.match(output, /<html lang="en">/);
    assert.match(output, /<h1>Brief<\/h1>/);
    assert.match(output, /href="https:\/\/example\.com"/);
    assert.doesNotMatch(output, /dir="rtl"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed finalizer creates document-level RTL HTML for a Hebrew project", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-finalize-hebrew-html-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const fakePandoc = await createFakePandoc(root);
    await writeFile(
      join(root, "work", "טיעון לוועדה.להפקה.md"),
      `<!-- editorlm-hebrew-html-start -->
<style>
html, body { direction: rtl !important; text-align: right !important; }
</style>
<!-- editorlm-hebrew-html-end -->

<div dir="rtl" lang="he" style="direction: rtl !important; text-align: right !important;">

# כותרת

> ציטוט

</div>
`,
      "utf8",
    );
    await execFileAsync("python", [
      join(root, ".editorlm", "tools", "finalize-document.py"),
      "--project-root", root,
      "--source", "work/טיעון לוועדה.להפקה.md",
      "--output", "work/טיעון לוועדה.html",
      "--format", "html",
    ], { env: { ...process.env, EDITORLM_PANDOC: fakePandoc } });
    const output = await readFile(join(root, "work", "טיעון לוועדה.html"), "utf8");
    assert.match(output, /<html lang="he" dir="rtl">/);
    assert.match(output, /<body dir="rtl">/);
    assert.match(output, /html,body\{direction:rtl!important;text-align:right!important\}/);
    assert.match(output, /@media print\{html,body\{direction:rtl!important;text-align:right!important\}\}/);
    assert.match(output, /blockquote\{border-right:3px solid #999;border-left:0/);
    assert.match(output, /<h1>כותרת<\/h1>/);
    assert.doesNotMatch(output, /editorlm-hebrew-html-start|&lt;style&gt;|&lt;div/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed Word finalizer uses Pandoc HTML-to-DOCX fallback without Word", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-word-fallback-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const fakePandoc = await createFakePandoc(root);
    await writeFile(join(root, "work", "brief.md"), `<!-- editorlm-hebrew-html-start -->
<style>html, body { direction: rtl !important; }</style>
<!-- editorlm-hebrew-html-end -->
<div dir="rtl">

# כותרת

טקסט עם [קישור](https://example.com) ו-**הדגשה**.

</div>
`, "utf8");
    await execFileAsync("python", [
      join(root, ".editorlm", "tools", "finalize-word.py"), "--project-root", root,
      "--source", "work/brief.md", "--force-fallback", "--open-in", "none",
    ], { env: { ...process.env, EDITORLM_PANDOC: fakePandoc } });
    const output = await readFile(join(root, "work", "brief.docx"));
    assert.deepEqual(output.subarray(0, 2), Buffer.from("PK"));
    assert.doesNotMatch(output.toString("utf8"), /editorlm-hebrew-html-start|<style>|<div dir=/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed Word finalizer opens HTML before placing formatted content in a template", async () => {
  const tool = await readFile(join("resources", "project-shell", "tools", "finalize-word.py"), "utf8");
  assert.match(tool, /\$import = \$word\.Documents\.Open/);
  assert.match(tool, /\$range\.FormattedText = \$import\.Content\.FormattedText/);
  assert.doesNotMatch(tool, /\$range\.InsertFile/);
  assert.match(tool, /temporary \/ "input\.html"/);
  assert.match(tool, /--from=html.*--to=docx/s);
  assert.match(tool, /except WordUnavailable:\s*\n\s*fallback/s);
});

async function runOcrSource(
  root: string,
  source: string,
  completeReview = false,
  environment?: NodeJS.ProcessEnv,
  agentVision = false,
  agentVisionPages?: string,
): Promise<void> {
  await processBasicTextSource(root, source);
  const args = [
    join(root, ".editorlm", "tools", "ocr-source.py"),
    "--project-root", root,
    "--source", source,
  ];
  if (completeReview) args.push("--complete-review");
  if (agentVision) args.push("--agent-vision");
  if (agentVisionPages) args.push("--agent-vision-pages", agentVisionPages);
  if (environment?.EDITORLM_OCR_TEST_FIXTURE) args.unshift(join(process.cwd(), "test/azure_ocr_workflow_fixture.py"));
  await execFileAsync("python", args, { env: environment });
}

async function fakeOcrEnvironment(root: string, includePdfRenderer = false): Promise<NodeJS.ProcessEnv> {
  const runtime = join(root, "fake-ocr-runtime");
  const tessdata = join(runtime, "tessdata");
  await mkdir(tessdata, { recursive: true });
  for (const language of ["eng", "heb", "osd"]) {
    await writeFile(join(tessdata, `${language}.traineddata`), "test fixture", "utf8");
  }
  const testFixtureMarker = join(runtime, ".editorlm-ocr-test-fixture");
  await writeFile(testFixtureMarker, "Offline Azure workflow fixture\n", "utf8");
  return {
    ...process.env,
    EDITORLM_OCR_TEST_FIXTURE: testFixtureMarker,
    EDITORLM_TESSDATA_DIR: tessdata,
    FAKE_AZURE_LOG: join(runtime, "calls.log"),
    FAKE_OCR_TEXT: "Raw OCR evidence with uncertain wording.\n",
    FAKE_OCR_TSV: fakeTsv([{ text: "uncertain", confidence: 55 }, { text: "evidence", confidence: 96 }]),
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

function fakeTsv(tokens: Array<{ text: string; confidence: number }>): string {
  const header = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
  const rows = tokens.map((token, index) =>
    `5\t1\t1\t1\t1\t${index + 1}\t${10 + index * 20}\t20\t18\t20\t${token.confidence}\t${token.text}`);
  return `${header}\n${rows.join("\n")}\n`;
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
    ".editorlm/knowledge/corpus",
    ".editorlm/processed",
    "user Skills",
    ".editorlm/state",
    ".editorlm/templates/defaults",
    ".editorlm/tmp",
    ".editorlm/tools",
    ".agents/skills",
    ".vscode",
  ]);
});

test("optional excluded folder is never created by initialization or restore and user contents survive", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-optional-excluded-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    assert.deepEqual(await readdir(join(root, "sources")), []);
    await restoreEditorLmWorkflowDefaults(root);
    assert.deepEqual(await readdir(join(root, "sources")), []);
    await mkdir(join(root, "sources", "excluded"));
    const original = join(root, "sources", "excluded", "user.txt");
    await writeFile(original, "User-managed excluded document");
    await restoreEditorLmWorkflowDefaults(root);
    await initializeProject(root, { conversation: "English", artifact: "English" });
    assert.equal(await readFile(original, "utf8"), "User-managed excluded document");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("core setup never provisions law; upgrades retain existing law copies", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-impairment-schedule-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const target = join(root, ".editorlm", "law", "impairment-schedule");
    const medical = join(root, ".editorlm", "knowledge", "medical");
    await assert.rejects(access(medical));
    await assert.rejects(access(target));
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "DisabilityStatue.html"), "retained original");
    await restoreEditorLmWorkflowDefaults(root);
    await assert.rejects(access(medical));
    await mkdir(medical, {recursive: true});
    const index = join(medical, "MEDICAL_EVIDENCE.md");
    await writeFile(index, "Approved internal evidence");
    const visibleIndex = join(root, "work", "MEDICAL_EVIDENCE.md");
    await writeFile(visibleIndex, "User-reviewed medical evidence");
    await restoreEditorLmWorkflowDefaults(root);
    assert.equal(await readFile(index, "utf8"), "Approved internal evidence");
    assert.equal(await readFile(visibleIndex, "utf8"), "User-reviewed medical evidence");
    assert.equal(await readFile(join(target, "DisabilityStatue.html"), "utf8"), "retained original");
  } finally { await rm(root, { recursive: true, force: true }); }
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
      "*.msg": "editorlm-email-reader.msg",
      "*.eml": "editorlm-email-reader.eml",
      "*.md": "vscode.markdown.preview.editor",
      "*.markdown": "vscode.markdown.preview.editor",
      "*.pdf": "editorlm.pdfView",
      "*.html": "editorlm.htmlPreview",
      "*.htm": "editorlm.htmlPreview",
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
      "files.readonlyInclude": { "**/vendor/**": true },
      "workbench.editorAssociations": {
        "*.md": "default",
        "*.markdown": "vscode.markdown.preview.editor",
        "*.docx": "office-viewer.docx",
        "*.pptx": "user.custom-pptx",
        "*.msg": "user.custom-msg",
        "*.eml": "emailReader.eml",
        "*.html": "default",
        "*.htm": "workbench.editor.browser",
      },
      "editor.wordWrap": "on",
    }), "utf8");

    await initializeProject(root, { conversation: "English", artifact: "English" });
    const settings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as Record<string, any>;
    assert.deepEqual(settings["files.exclude"], {
      "**/*.tmp": true,
      ...Object.fromEntries(editorLmFileExclusionKeys.map((key) => [key, true])),
    });
    assert.deepEqual(settings["files.readonlyInclude"], {
      "**/vendor/**": true,
      "AGENTS.md": true,
      ".editorlm/PROJECT_MAP.md": true,
      ".agents/skills/editorlm-*": true,
      ".agents/skills/editorlm-*/**": true,
      "CLAUDE.md": true,
      ".claude/skills/editorlm-*": true,
      ".claude/skills/editorlm-*/**": true,
      ".editorlm/tools": true,
      ".editorlm/tools/**": true,
      ".editorlm/templates/defaults": true,
      ".editorlm/templates/defaults/**": true,
      ".editorlm/law": true,
      ".editorlm/law/**": true,
    });
    assert.equal(settings["workbench.editorAssociations"]["*.md"], "default");
    assert.equal(settings["workbench.editorAssociations"]["*.html"], "default");
    assert.equal(settings["workbench.editorAssociations"]["*.htm"], "editorlm.htmlPreview");
    assert.equal(settings["workbench.editorAssociations"]["*.markdown"], "vscode.markdown.preview.editor");
    assert.equal(settings["workbench.editorAssociations"]["*.docx"], "ooxmlViewer.docxEditor");
    assert.equal(settings["workbench.editorAssociations"]["*.pptx"], "user.custom-pptx");
    assert.equal(settings["workbench.editorAssociations"]["*.msg"], "user.custom-msg");
    assert.equal(settings["workbench.editorAssociations"]["*.eml"], "editorlm-email-reader.eml");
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

test("concurrent desktop opens leave current managed assets alone and repair only missing or changed files", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-reopen-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const capabilities = await readProjectCapabilities(root);
    await writeProjectCapabilities(root, { ...capabilities, hosts: ["codex", "claude-code", "github-copilot"] });
    const skill = "user Skills/local-note/SKILL.md";
    await mkdir(join(root, "user Skills/local-note"), { recursive: true });
    await writeFile(join(root, skill), "---\nname: local-note\ndescription: Local notes.\n---\nKeep this text.\n");
    await refreshManagedProjectShell(root);
    const map = ".editorlm/PROJECT_MAP.md", tool = ".editorlm/tools/office_images.py";
    const template = ".editorlm/templates/defaults/Hebrew-Template.dotx";
    const workspace = ".vscode/settings.json";
    const customized = JSON.parse(await readFile(join(root, workspace), "utf8"));
    customized["editor.fontSize"] = 18;
    await writeFile(join(root, workspace), JSON.stringify(customized, null, "\t") + "\r\n");
    const tracked = [map, tool, template, skill, workspace, ".editorlm/tools/email_source.py", ".editorlm/state/capabilities.json",
      ".editorlm/state/managed-skill-stubs.json", ".editorlm/state/user-skill-stubs.json", "AGENTS.md", "CLAUDE.md",
      ".agents/skills/editorlm-source-processing/SKILL.md", ".agents/skills/local-note/SKILL.md"];
    const original = new Map(await Promise.all(tracked.map(async name => [name, await readFile(join(root, name))] as const)));
    const stamp = new Date("2024-01-01T00:00:00Z");
    for (const name of tracked) await utimes(join(root, name), stamp, stamp);
    const open = async () => {
      await refreshManagedProjectShell(root);
      await upgradeProjectEditorAssociations(root);
    };
    const reopen = () => Promise.all([open(), open()]);
    await reopen();
    for (const name of tracked) assert.equal((await stat(join(root, name))).mtimeMs, stamp.getTime(), name);

    const changed = Buffer.from(original.get(tool)!);
    changed[0] = changed[0]! ^ 1;
    await writeFile(join(root, tool), changed);
    await utimes(join(root, tool), stamp, stamp);
    await rm(join(root, template));
    await writeFile(join(root, map), "Incomplete map");
    await reopen();
    for (const name of tracked) {
      assert.deepEqual(await readFile(join(root, name)), original.get(name), name);
      if (![map, tool, template].includes(name)) assert.equal((await stat(join(root, name))).mtimeMs, stamp.getTime(), name);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("managed project guidance comes from packaged assets while project settings and user skills survive refresh", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-managed-assets-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "English" });

    const settingsPath = join(root, ".editorlm", "PROJECT_SETTINGS.md");
    const settings = await readFile(settingsPath, "utf8");
    assert.match(settings, /^---\r?\neditorlm_project_settings: 2\r?$/m);
    assert.match(settings, /^conversation_language: he\r?$/m);
    assert.match(settings, /^artifact_language: en\r?$/m);
    await assert.rejects(access(join(root, ".editorlm", "state", "project-settings.json")));

    const userSkillPath = join(root, "user Skills", "preferred-method", "SKILL.md");
    await mkdir(join(root, "user Skills", "preferred-method"), { recursive: true });
    const userSkill = "---\nname: preferred-method\ndescription: Follow the user's preferred method.\n---\n\n# User-owned skill\n";
    await writeFile(userSkillPath, userSkill, "utf8");
    await writeFile(join(root, "AGENTS.md"), "# Altered managed router\n", "utf8");
    await writeFile(join(root, ".editorlm", "PROJECT_MAP.md"), "# Altered managed map\n", "utf8");
    await writeFile(settingsPath, `${settings}\nUser-preserved setting note.\n`, "utf8");

    await assert.rejects(restoreEditorLmWorkflowDefaults(root), /codex_router_collision/);
    assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), "# Altered managed router\n");
    await writeFile(join(root, "AGENTS.md"), await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"), "utf8");
    await restoreEditorLmWorkflowDefaults(root);

    assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"));
    assert.equal(
      await readFile(join(root, ".editorlm", "PROJECT_MAP.md"), "utf8"),
      renderManagedAsset(await readFile(join("resources", "project-shell", "PROJECT_MAP.md"), "utf8"), 2) + capabilityMapSection(await readProjectCapabilities(root)),
    );
    const envelope = await readFile(join(root, ".agents", "skills", "editorlm-source-processing", "SKILL.md"), "utf8");
    assert.match(envelope, /^name: editorlm-source-processing$/m);
    assert.match(envelope, /Call the MCP tool `get_skill`/);
    await assert.rejects(access(join(root, ".editorlm", "skills", "defaults")));
    assert.match(await readFile(settingsPath, "utf8"), /User-preserved setting note\./);
    assert.equal(await readFile(userSkillPath, "utf8"), userSkill);
    assert.match(
      await readFile(join(root, ".agents", "skills", "preferred-method", "SKILL.md"), "utf8"),
      /user Skills\/preferred-method\/SKILL\.md/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prebundled GitHub skill activates only with a core declaration in both hosts", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-deferred-github-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const state = await readProjectCapabilities(root);
    state.hosts = ["codex", "claude-code"];
    await writeProjectCapabilities(root, state);
    await restoreEditorLmWorkflowDefaults(root);
    const paths = [".agents", ".claude"].map(host => join(root, host, "skills", "editorlm-source-acquisition", "SKILL.md"));
    for (const target of paths) await assert.rejects(access(target));
    state.enabled["editorlm.core"].skills!.push({ name: "editorlm-source-acquisition", description: "Inspect public repositories." });
    await writeProjectCapabilities(root, state);
    await restoreEditorLmWorkflowDefaults(root);
    for (const target of paths) {
      assert.equal(await readFile(target, "utf8"), (await readFile(join("resources", "project-shell", "skills", "stubs", "source-acquisition", "SKILL.md"), "utf8")) + (target.includes(".agents") ? "\n" + guidanceCodeModeHint.trim() + "\n" : ""));
    }
    state.enabled["editorlm.core"].skills!.pop();
    await writeProjectCapabilities(root, state);
    await restoreEditorLmWorkflowDefaults(root);
    for (const target of paths) await assert.rejects(access(target));
    // Deferral must not allow a broken mandatory declaration or unknown skill.
    const mandatory = state.enabled["editorlm.core"].skills!.pop()!;
    await writeProjectCapabilities(root, state);
    await assert.rejects(restoreEditorLmWorkflowDefaults(root), /capability_skill_declaration_mismatch/);
    state.enabled["editorlm.core"].skills!.push(mandatory, { name: "editorlm-unknown", description: "Unknown." });
    await writeProjectCapabilities(root, state);
    await assert.rejects(restoreEditorLmWorkflowDefaults(root), /capability_skill_declaration_mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("managed refresh refuses a missing core skill declaration instead of retiring core envelopes", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-core-declaration-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const state = await readProjectCapabilities(root);
    delete state.enabled["editorlm.core"].skills;
    await writeProjectCapabilities(root, state);
    const envelope = join(root, ".agents", "skills", "editorlm-draft", "SKILL.md");
    const before = await readFile(envelope, "utf8");
    await assert.rejects(restoreEditorLmWorkflowDefaults(root), /capability_state_repair_required/);
    assert.equal(await readFile(envelope, "utf8"), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("existing projects migrate once to the packaged router without mixing legacy guidance", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-router-migration-"));
  try {
    const legacyAgents = "# Legacy EditorLM guide\n\n<!-- editorlm-agent-workflow: v20 -->\nLegacy embedded workflow.\n";
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await writeFile(join(root, "AGENTS.md"), legacyAgents, "utf8");
    await writeFile(join(root, ".editorlm", "state", "project-settings.json"), JSON.stringify({
      conversation: "Hebrew",
      artifact: "English",
      layoutVersion: 2,
    }), "utf8");
    await adoptManagedTestRouter(root);

    await refreshManagedProjectShell(root);
    await refreshManagedProjectShell(root);

    const packagedRouter = await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8");
    assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), packagedRouter);
    assert.doesNotMatch(await readFile(join(root, "AGENTS.md"), "utf8"), /Legacy embedded workflow/);
    assert.equal(await readFile(join(root, ".editorlm", "migrations", "AGENTS.legacy.md"), "utf8"), legacyAgents);
    assert.match(await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8"), /^conversation_language: he\r?$/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("every project-initialization entry point enforces the active account gate", async () => {
  const extension = await readFile("src/extension.ts", "utf8");
  const initializer = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  assert.match(initializer, /await account\.state\(\) !== "active"/);
  assert.match(extension, /registerCommand\("editorlm.initializeProject", async \(\) => \{\s*try \{ await openCapabilitySetup/);
  assert.match(extension, /registerCommand\("editorlm.manageCapabilities", async \(reusePanel\?: vscode.WebviewPanel\) => \{\s*try \{ await openCapabilitySetup/);
  assert.doesNotMatch(extension, /await initializeProject\(/);
});

test("restoring EditorLM workflow defaults preserves sources, knowledge, user skills, and writing artifacts", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-restore-defaults-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "English" });
    await writeFile(join(root, "AGENTS.md"), "# Changed workflow\n", "utf8");
    await writeFile(join(root, ".editorlm", "tools", "extract-source.py"), "# Changed managed tool\n", "utf8");
    await mkdir(join(root, "user Skills", "my-method"), { recursive: true });
    await writeFile(join(root, "user Skills", "my-method", "SKILL.md"), "# My user skill\n", "utf8");
    await mkdir(join(root, "sources"), { recursive: true });
    await writeFile(join(root, "sources", "evidence.txt"), "Original evidence\n", "utf8");
    await writeFile(join(root, ".editorlm", "knowledge", "corpus", "NOTES.md"), "Existing summary\n", "utf8");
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

    await assert.rejects(restoreEditorLmWorkflowDefaults(root), /codex_router_collision/);
    assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), "# Changed workflow\n");
    await writeFile(join(root, "AGENTS.md"), await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"), "utf8");
    await restoreEditorLmWorkflowDefaults(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.equal(agents, await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"));
    assert.match(agents, /get_project_workflow/);
    assert.doesNotMatch(agents, /\| Action \| Default skill \|/);
    const projectSettings = await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8");
    assert.match(projectSettings, /^conversation_language: he\r?$/m);
    assert.match(projectSettings, /^artifact_language: en\r?$/m);
    const restoredSourceSkill = await readFile(join(root, ".agents", "skills", "editorlm-source-processing", "SKILL.md"), "utf8");
    assert.match(restoredSourceSkill, /^name: editorlm-source-processing$/m);
    assert.match(restoredSourceSkill, /Call the MCP tool `get_skill`/);
    await assert.rejects(access(join(root, ".editorlm", "skills", "defaults")));
    assert.match(await readFile(join(root, ".editorlm", "tools", "extract-source.py"), "utf8"), /def extract_pdf/);
    await assert.rejects(stat(join(root, ".editorlm", "tools", "build_hebrew_docx.py")), { code: "ENOENT" });
    assert.equal(await readFile(join(root, ".editorlm", "tools", "build-evidence-pdf.py"), "utf8"), await readFile(join("resources", "project-shell", "tools", "build-evidence-pdf.py"), "utf8"));
    assert.equal(await readFile(join(root, ".editorlm", "tools", "finalize-document.py"), "utf8"), await readFile(join("resources", "project-shell", "tools", "finalize-document.py"), "utf8"));
    await stat(join(root, "user Skills"));
    assert.equal(await readFile(join(root, "user Skills", "my-method", "SKILL.md"), "utf8"), "# My user skill\n");
    assert.equal(await readFile(join(root, "sources", "evidence.txt"), "utf8"), "Original evidence\n");
    assert.equal(await readFile(join(root, ".editorlm", "knowledge", "corpus", "NOTES.md"), "utf8"), "Existing summary\n");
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
    assert.match(await readFile(join(root, ".agents", "skills", "editorlm-finalize", "SKILL.md"), "utf8"), /"editorlm-finalize"/);
    const restoredSettings = JSON.parse(await readFile(join(root, ".vscode", "settings.json"), "utf8")) as Record<string, any>;
    assert.deepEqual(restoredSettings["files.exclude"], { "**/*.tmp": true });
    assert.equal(restoredSettings["files.readonlyInclude"][".agents/skills/editorlm-*/**"], true);
    assert.equal(restoredSettings["files.readonlyInclude"][".editorlm/tools/**"], true);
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
    "sources/excluded/not-for-this-project.pdf",
    "planning/plan.md",
    "tools/README.md",
    "AGENTS.md",
    "PROJECT_MAP.md",
    "PROJECT_NOTES.md",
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
    "sources/excluded/ignored.pdf",
    "sources/cases/excluded/evidence.pdf",
    "user Skills/custom/SKILL.md",
    "sources/research/examples/evidence.pdf",
    "sources/cases/templates/exhibit.pdf",
    "work/report.md",
  ], 2);

  assert.deepEqual(inventory.unprocessed.map((item) => item.path), [
    "sources/cases/excluded/evidence.pdf",
    "sources/cases/templates/exhibit.pdf",
    "sources/research/examples/evidence.pdf",
  ]);
  assert.deepEqual(inventory.needsPlacementReview, []);
  assert.equal(inventory.excludedCount, 1);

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
    await mkdir(join(root, "sources", "excluded"));
    await writeFile(join(root, "sources", "excluded", "original.txt"), "User-excluded document\n", "utf8");
    assert.deepEqual(await processBasicSourcePath(root, "sources/excluded/original.txt"), []);
    await assert.rejects(runSourceExtractor(root, "sources/excluded/original.txt"), /Reserved source-material path is not evidence/);
    await assert.rejects(runOcrSource(root, "sources/excluded/original.txt"), /Reserved source-material path is not evidence/);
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
    const settings = await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8");
    assert.match(settings, /^layout_version: 2\r?$/m);
    await assert.rejects(access(join(root, ".editorlm", "state", "project-settings.json")));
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
    assert.equal(registry.sources["sources/analysis.py"].lastProcessed.lineCount, 2);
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
    assert.equal(registry.sources["sources/notes.md"].lastProcessed.lineCount, 3);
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

    const toolPath = join(root, ".editorlm", "tools", "extract-source.py");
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
    assert.match(parsedText, /Party/);
    assert.match(parsedText, /Position/);
    assert.doesNotMatch(parsedText, /ignored\(\)/);
    const locations = JSON.parse(await readFile(join(root, ...processed.locationMapPath.split("/")), "utf8")) as {
      sourcePath: string;
      entries: Array<{ sourceLocation: string; parsedTextLineStart: number }>;
    };
    assert.equal(locations.sourcePath, "sources/article.html");
    assert.ok(locations.entries.some((entry) => entry.sourceLocation === "document/html[1]/body[1]/h1[1]"));
    assert.ok(locations.entries.some((entry) => entry.sourceLocation === "document/html[1]/body[1]/table[1]/tr[2]"));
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
    await processBasicTextSource(root, "sources/broken.htm");

    await execFileAsync("python", [
      join(root, ".editorlm", "tools", "extract-source.py"),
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
    assert.match(xlsx.text, /Smith \| 2 \| Formula expression: =B2\*2 \[cached result not extracted\]/);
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

test("the shared PDF extractor retains richer Latin text and flags uncertain Hebrew without coordinates", async () => {
  const tools = join("resources", "project-shell", "tools");
  const { stdout } = await execFileAsync("python", ["-B", "-c", `import sys, json
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
from pdf_text import PdfTextExtractor
class Page(dict):
    def extract_text(self, extraction_mode='plain'):
        return self[extraction_mode]
reader = SimpleNamespace(pages=[
    Page({'/Contents': True}, plain='The complete sentence', layout='sentence'),
    Page({'/Contents': True}, plain='ליווי שבועי', layout='יעובש יוויל     extra')
])
with PdfTextExtractor(reader) as extractor:
    print(json.dumps([extractor.page(1), extractor.page(2)]))`, tools]);
  const [english, hebrew] = JSON.parse(stdout);
  assert.equal(english[0], "The complete sentence");
  assert.equal(hebrew[0], "ליווי שבועי");
  assert.equal(hebrew[1].warnings[0].reason, "positions_unavailable");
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

test("Stage 10 OCR retains mandatory review and reuses completed canonical text", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-image-ocr-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await mkdir(join(root, "sources"), { recursive: true });
    const imagePath = join(root, "sources", "scan.png");
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", imagePath]);
    const original = await readFile(imagePath);
    const environment = await fakeOcrEnvironment(root);
    const unsupportedOverride = { ...environment };
    delete unsupportedOverride.EDITORLM_OCR_TEST_FIXTURE;
    await assert.rejects(runOcrSource(root, "sources/scan.png", false, unsupportedOverride), /Azure OCR requires the registered processing queue/);

    await runOcrSource(root, "sources/scan.png", false, environment);

    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    let registry = JSON.parse(await readFile(registryPath, "utf8")) as {
      sources: Record<string, {
        lastAttempt: { outcome: string };
        ocrPending?: { reviewQueuePath: string; correctionsPath: string; reviewStatus: string };
        lastProcessed?: { parsedTextPath: string; locationMapPath: string; ocrReviewStatus: string; ocrManifestPath: string };
      }>;
    };
    const pending = registry.sources["sources/scan.png"].ocrPending!;
    assert.equal(registry.sources["sources/scan.png"].lastAttempt.outcome, "review-required");
    assert.equal(pending.reviewStatus, "required");
    const queue = JSON.parse(await readFile(join(root, ...pending.reviewQueuePath.split("/")), "utf8")) as {
      sourceBinding: unknown; items: Array<{ id: string; reasons: string[]; imagePath: string; lowConfidenceRegions: unknown[] }>;
    };
    assert.equal(queue.items[0].id, "page-0001");
    assert.ok(queue.items[0].reasons.includes("azure-low-confidence"));
    await stat(join(root, ...queue.items[0].imagePath.split("/")));
    const artifactRoot = pending.reviewQueuePath.split("/").slice(0, -2);
    await assert.rejects(stat(join(root, ...artifactRoot, "parsed-text.txt")));

    await assert.rejects(runOcrSource(root, "sources/scan.png", true, environment), /OCR review is incomplete/);
    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ sourceBinding: queue.sourceBinding, itemId: "page-0001", status: "corrected", reviewedText: "Reviewed OCR evidence." })}\n`,
      "utf8",
    );
    await runOcrSource(root, "sources/scan.png", true, environment);

    registry = JSON.parse(await readFile(registryPath, "utf8"));
    const processed = registry.sources["sources/scan.png"].lastProcessed!;
    assert.equal(registry.sources["sources/scan.png"].lastAttempt.outcome, "processed");
    assert.equal(processed.ocrReviewStatus, "complete");
    assert.equal(registry.sources["sources/scan.png"].ocrPending, undefined);
    const parsedText = await readFile(join(root, ...processed.parsedTextPath.split("/")), "utf8");
    assert.match(parsedText, /Visual OCR review completed: text corrected against the original page/);
    assert.match(parsedText, /Reviewed OCR evidence/);
    const locations = JSON.parse(await readFile(join(root, ...processed.locationMapPath.split("/")), "utf8"));
    assert.match(JSON.stringify(locations), /ocr-reviewed-corrected/);
    assert.equal(locations.schemaVersion, 4);
    assert.equal(locations.pageCount, 1);
    assert.equal(locations.entries[0].visualReviewStatus, "corrected");
    assert.equal(locations.entries[0].sourcePath, "sources/scan.png");
    assert.equal(locations.entries[0].pageNumber, 1);
    assert.deepEqual(await readFile(imagePath), original);

    await runOcrSource(root, "sources/scan.png", false, environment);
    registry = JSON.parse(await readFile(registryPath, "utf8"));
    assert.equal(registry.sources["sources/scan.png"].ocrPending, undefined);
    assert.equal(registry.sources["sources/scan.png"].lastAttempt.outcome, "processed");
    const repeatedManifest = registry.sources["sources/scan.png"].lastProcessed!.ocrManifestPath;
    const repeatedQueue = JSON.parse(await readFile(join(root, repeatedManifest.replace(/manifest\.json$/, "review-queue.json")), "utf8"));
    assert.deepEqual(repeatedQueue.items, []);
    await runOcrSource(root, "sources/scan.png", true, environment);
    registry = JSON.parse(await readFile(registryPath, "utf8"));
    const repeatedText = await readFile(join(root, ...registry.sources["sources/scan.png"].lastProcessed!.parsedTextPath.split("/")), "utf8");
    assert.equal((repeatedText.match(/Visual OCR review completed/g) ?? []).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("user completion republishes immutable OCR text and shifted locations without claiming visual verification", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-user-completion-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const source = "sources/completion.png";
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", join(root, source)]);
    await runOcrSource(root, source, false, undefined, true);
    const service = new ManagedToolService(root, async () => {});
    const queue = await service.getSourceReviewQueue(source) as {items: Array<{id: string}>};
    const id = queue.items[0]!.id;
    await submitFixturePageReview(service, source, id, "unresolved", "Readable portion", "Missing last sentence");
    assert.equal((await service.getSourceReviewQueue(source) as {items: unknown[]}).items.length, 0);
    assert.equal((await service.getSourceUnresolvedPages(source)).items.length, 1);
    await runOcrSource(root, source, true);
    const before = await service.getSourceRecord(source) as any;
    const oldPath = before.record.lastProcessed.parsedTextPath;
    const oldText = await readFile(join(root, oldPath), "utf8");
    const registryPath = join(root, ".editorlm/state/source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8"));
    registry.sources[source].navigation = {version: before.version, description: "Preserved description", complete: true};
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    const completionPath = join(root, "work/UNREADABLE_PAGES.md");
    await writeFile(completionPath, "Readable portion\nUser completion\nExtra line", "utf8");
    await submitFixturePageReview(service, source, id, "corrected", await readFile(completionPath, "utf8"), undefined, "user_supplied_unverified");
    const after = await service.completeSourceReview(source) as any;
    assert.equal(typeof after.result.stdout, "string");
    assert.deepEqual(after.version, after.result.version);
    assert.deepEqual(Object.keys(after.sourceState.domains).sort(), ["completion", "embedding", "extraction"]);
    assert.ok(Array.isArray(after.refreshChanges));
    assert.equal(after.record.navigation.complete, false);
    assert.equal(after.record.navigation.stale, true);
    assert.equal(after.record.navigation.description, "Preserved description");
    assert.notEqual(after.version.canonicalTextSha256, before.version.canonicalTextSha256);
    assert.notEqual(after.record.lastProcessed.parsedTextPath, oldPath);
    assert.equal(await readFile(join(root, oldPath), "utf8"), oldText);
    assert.equal((await service.getSourceUnresolvedPages(source)).items.length, 0);
    const read = await service.readSourceText(source, {location: "page[1]"}) as any;
    assert.equal(read.lines.length, 4);
    assert.match(read.lines[0].text, /not visually verified/);
    assert.equal(read.lines[3].locations[0].parsedTextLineEnd, 4);
    assert.equal(read.lines[0].locations[0].textOrigin, "user_supplied_unverified");
    assert.doesNotMatch(read.lines.map((line: any) => line.text).join("\n"), /Visual review completed/);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test("Azure OCR retains literal quotes and high-confidence text with route protection", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-ocr-threshold-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const imagePath = join(root, "sources", "threshold.png");
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", imagePath]);
    const environment = await fakeOcrEnvironment(root);
    environment.FAKE_OCR_TEXT = "Ten OCR content tokens remain readable for exact threshold verification.\n";
    environment.FAKE_OCR_TSV = fakeTsv([
      { text: "alpha", confidence: 60 }, { text: "beta", confidence: 60 },
      { text: "\"", confidence: 95 }, { text: "gamma", confidence: 95 },
      { text: "delta", confidence: 95 }, { text: "epsilon", confidence: 95 },
      { text: "zeta", confidence: 95 }, { text: "eta", confidence: 95 },
      { text: "theta", confidence: 95 }, { text: "iota", confidence: 95 },
      { text: "kappa", confidence: 95 },
    ]);

    await runOcrSource(root, "sources/threshold.png", false, environment);
    let registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const record = registry.sources["sources/threshold.png"];
    assert.equal(record.ocrPending, undefined);
    assert.equal(record.lastAttempt.outcome, "processed");
    const manifestPath = join(root, record.lastProcessed.ocrManifestPath);
    const queue = JSON.parse(await readFile(manifestPath.replace(/manifest\.json$/, "review-queue.json"), "utf8"));
    assert.deepEqual(queue.items, []);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.pages[0].wordCount, 11);
    // Literal punctuation is retained but excluded from the confidence denominator.
    assert.equal(manifest.pages[0].ocrQuality.contentTokenCount, 10);
    assert.equal(manifest.pages[0].ocrQuality.lowContentRate, 0.2);
    assert.equal(manifest.pages[0].ocrQuality.lowContentTokenCount, 2);

    await runOcrSource(root, "sources/threshold.png", true, environment);
    registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const parsed = await readFile(join(root, ...registry.sources["sources/threshold.png"].lastProcessed.parsedTextPath.split("/")), "utf8");
    assert.doesNotMatch(parsed, /Visual OCR review/);

    const preserved = registry.sources["sources/threshold.png"].lastProcessed;
    await assert.rejects(runOcrSource(root, "sources/threshold.png", false, undefined, false, "1"), /source_review_route_conflict/);
    const rejected = JSON.parse(await readFile(join(root, ".editorlm/state/source-registry.json"), "utf8"));
    assert.equal(rejected.sources["sources/threshold.png"].lastAttempt.errorCode, "source_review_route_conflict");
    assert.deepEqual(rejected.sources["sources/threshold.png"].lastProcessed, preserved);
    // Vision preparation remains supported for a different, unprocessed source.
    const visionSource = "sources/vision.png";
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(501,300),'white').save(sys.argv[1])", join(root, visionSource)]);
    await runOcrSource(root, visionSource, false, undefined, false, "1");
    registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const visionPending = registry.sources[visionSource].ocrPending;
    const visionQueue = JSON.parse(await readFile(join(root, ...visionPending.reviewQueuePath.split("/")), "utf8"));
    assert.deepEqual(visionQueue.items[0].reasons, ["agent-vision-transcription"]);
    await writeFile(
      join(root, ...visionPending.correctionsPath.split("/")),
      `${JSON.stringify({ sourceBinding: visionQueue.sourceBinding, itemId: "page-0001", status: "corrected", reviewedText: "Visually reviewed complete page." })}\n`,
      "utf8",
    );
    await runOcrSource(root, visionSource, true);
    registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const visuallyReviewed = await readFile(join(root, ...registry.sources[visionSource].lastProcessed.parsedTextPath.split("/")), "utf8");
    assert.match(visuallyReviewed, /Visual review completed: page transcribed against the original/);

    await runOcrSource(root, visionSource, false, undefined, false, "1");
    registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const repeatedVisionRecord = registry.sources[visionSource];
    assert.equal(repeatedVisionRecord.ocrPending, undefined);
    assert.equal(repeatedVisionRecord.lastAttempt.outcome, "processed");
    const repeatedVisionQueue = JSON.parse(await readFile(join(root, repeatedVisionRecord.lastProcessed.ocrManifestPath.replace(/manifest\.json$/, "review-queue.json")), "utf8"));
    assert.deepEqual(repeatedVisionQueue.items, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stage 10 OCR does not route short high-confidence text", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-ocr-divider-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const imagePath = join(root, "sources", "divider.png");
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", imagePath]);
    const environment = await fakeOcrEnvironment(root);
    environment.FAKE_OCR_TEXT = "אורתופד\n";
    environment.FAKE_OCR_TSV = fakeTsv([{ text: "אורתופד", confidence: 96 }]);

    await runOcrSource(root, "sources/divider.png", false, environment);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const record = registry.sources["sources/divider.png"];
    assert.equal(record.ocrPending, undefined);
    assert.equal(record.lastAttempt.outcome, "processed");
    const manifestPath = join(root, record.lastProcessed.ocrManifestPath);
    const queue = JSON.parse(await readFile(manifestPath.replace(/manifest\.json$/, "review-queue.json"), "utf8"));
    assert.deepEqual(queue.items, []);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.pages[0].ocrQuality.contentTokenCount, 1);
    assert.equal("inkPercent" in manifest.pages[0].ocrQuality, false);
    assert.equal("tokensPerInkPercent" in manifest.pages[0].ocrQuality, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Azure OCR keeps source and artifact paths in a Hebrew-named project", async () => {
  const root = await mkdtemp(join(tmpdir(), "עורך-ocr-relative-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "Hebrew" });
    const imagePath = join(root, "sources", "סריקה בעברית.png");
    await execFileAsync("python", ["-c", "from PIL import Image; import sys; Image.new('RGB',(500,300),'white').save(sys.argv[1])", imagePath]);
    const environment = await fakeOcrEnvironment(root);

    await runOcrSource(root, "sources/סריקה בעברית.png", false, environment);

    const registry = JSON.parse(await readFile(join(root, ".editorlm/state/source-registry.json"), "utf8"));
    const pending = registry.sources["sources/סריקה בעברית.png"].ocrPending;
    const manifest = JSON.parse(await readFile(join(root, pending.reviewQueuePath.replace(/review-queue\.json$/, "manifest.json")), "utf8"));
    assert.equal(manifest.pages[0].provider, "azure-document-intelligence");
    assert.equal(manifest.pages[0].rawTextPath.startsWith(".editorlm/"), true);
    assert.equal((await readFile(environment.FAKE_AZURE_LOG!, "utf8")).trim(), "1");
    await stat(join(root, manifest.pages[0].imagePath));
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
      `${JSON.stringify({ sourceBinding: queue.sourceBinding, itemId: "page-0001", status: "confirmed" })}\n`,
      "utf8",
    );
    await assert.rejects(runOcrSource(root, "sources/hebrew-scan.png", true), /needs a complete corrected transcription/);
    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ sourceBinding: queue.sourceBinding, itemId: "page-0001", status: "corrected", reviewedText: "Visible page." })}\n${JSON.stringify({ sourceBinding: queue.sourceBinding, itemId: "page-9999", status: "corrected", reviewedText: "Unknown page." })}\n`,
      "utf8",
    );
    await assert.rejects(runOcrSource(root, "sources/hebrew-scan.png", true), /unknown page items/);
    await writeFile(
      join(root, ...pending.correctionsPath.split("/")),
      `${JSON.stringify({ sourceBinding: queue.sourceBinding, itemId: "page-0001", status: "corrected", reviewedText: "תמלול חזותי מאומת." })}\n`,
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

test("Azure OCR reuses unchanged pages independently of retired local language data", async () => {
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

    let log = await readFile(environment.FAKE_AZURE_LOG!, "utf8");
    assert.equal(log.trim().split(/\r?\n/).length, 1);
    await writeFile(join(environment.EDITORLM_TESSDATA_DIR!, "eng.traineddata"), "changed test fixture", "utf8");
    await runOcrSource(root, "sources/scan.pdf", false, environment);
    log = await readFile(environment.FAKE_AZURE_LOG!, "utf8");
    assert.equal(log.trim().split(/\r?\n/).length, 1);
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
    const artifactRoot = join(root, ...queuePath.split("/").slice(0, -1));
    const manifest = JSON.parse(await readFile(join(artifactRoot, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((page: { mode: string }) => page.mode), ["selectable", "ocr"]);
    assert.match(await readFile(join(artifactRoot, "raw", "page-0001.txt"), "utf8"), /selectable evidence remains authoritative/);
    const queue = JSON.parse(await readFile(join(root, ...queuePath.split("/")), "utf8"));
    assert.equal(queue.items[0].page, 2);
    const log = await readFile(environment.FAKE_AZURE_LOG!, "utf8");
    assert.equal(log.trim().split(/\r?\n/).length, 1);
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

    await runOcrSource(root, "sources/mixed-routing.pdf", false, environment, false, "2");
    await runOcrSource(root, "sources/mixed-routing.pdf", false, environment, false, "2");

    const registry = JSON.parse(await readFile(join(root, ".editorlm", "state", "source-registry.json"), "utf8"));
    const queuePath = registry.sources["sources/mixed-routing.pdf"].ocrPending.reviewQueuePath as string;
    const artifactRoot = join(root, ...queuePath.split("/").slice(0, -1));
    const manifest = JSON.parse(await readFile(join(artifactRoot, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((page: { mode: string }) => page.mode), ["selectable", "agent-vision", "ocr"]);
    const queue = JSON.parse(await readFile(join(root, ...queuePath.split("/")), "utf8"));
    assert.deepEqual(queue.items.map((item: { page: number }) => item.page), [2, 3]);
    assert.deepEqual(queue.items[0].reasons, ["agent-vision-transcription"]);
    const log = await readFile(environment.FAKE_AZURE_LOG!, "utf8");
    assert.equal(log.trim().split(/\r?\n/).length, 1, "the unchanged OCR page is reused on same-mode continuation");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("explicit vision selection queues selectable pages and completed reviews remain readable through MCP", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-selectable-vision-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const selectable = join(root, "selectable.pdf");
    const blank = join(root, "blank.pdf");
    const source = "sources/mixed.pdf";
    const sourcePath = join(root, source);
    await writeFile(selectable, buildSelectablePdf("Selectable evidence may contain reversed letters despite sufficient text length."));
    await writeFile(blank, buildSelectablePdf(""));
    await execFileAsync("python", ["-c", [
      "from pypdf import PdfReader, PdfWriter", "import sys", "w=PdfWriter()",
      "[w.add_page(p) for name in [sys.argv[1],sys.argv[1],sys.argv[2]] for p in PdfReader(name).pages]",
      "f=open(sys.argv[3],'wb'); w.write(f); f.close()",
    ].join(";"), selectable, blank, sourcePath]);
    const original = await readFile(sourcePath);
    const environment = await fakeOcrEnvironment(root, true);
    await runOcrSource(root, source, false, environment);
    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    let registry = JSON.parse(await readFile(registryPath, "utf8"));
    const pending = registry.sources[source].ocrPending;
    const artifact = join(root, ...pending.reviewQueuePath.split("/").slice(0, -1));
    const rawFirst = await readFile(join(artifact, "raw/page-0001.txt"), "utf8");
    const rawSecond = await readFile(join(artifact, "raw/page-0002.txt"), "utf8");
    const correctionPath = join(root, pending.correctionsPath);
    const priorReview = `${JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, source), itemId: "page-0003", status: "corrected", reviewedText: "Previously reviewed page." })}\n`;
    await writeFile(correctionPath, priorReview);
    await runOcrSource(root, source, true, environment);

    const service = new ManagedToolService(root, async () => undefined);
    const appearance = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
    assert.deepEqual(appearance.items, [], "plain text and reviewed scans need no extra appearance approval");

    // A later, explicit request must override usable extraction on only page 2.
    await runOcrSource(root, source, false, environment, false, "2");
    const latest = (await readSourceRegistry(root)).sources[source]!;
    const manifest = JSON.parse(await readFile(join(root, latest.ocrPending.reviewQueuePath.replace(/review-queue\.json$/, "manifest.json")), "utf8"));
    assert.deepEqual(manifest.pages.map((page: any) => page.mode), ["selectable", "agent-vision", "ocr"]);
    await access(join(root, manifest.pages[1].imagePath));
    assert.equal(await readFile(join(artifact, "raw/page-0001.txt"), "utf8"), rawFirst);
    assert.equal(await readFile(join(artifact, "raw/page-0002.txt"), "utf8"), rawSecond);
    assert.equal(await readFile(correctionPath, "utf8"), priorReview);
    const queued = await service.getSourceReviewQueue(source) as { items: Array<{ page: number }> };
    assert.deepEqual(queued.items.map(item => item.page), [2]);
    await assert.rejects(runOcrSource(root, source, true, environment), /review is incomplete/);
    await writeFile(join(root, latest.ocrPending.correctionsPath), priorReview + `${JSON.stringify({ sourceBinding: manifest.sourceBinding, itemId: "page-0002", status: "unresolved", note: "Some letters remain unclear", reviewedText: "Verified readable portion." })}\n`);
    await runOcrSource(root, source, true, environment);
    registry = JSON.parse(await readFile(registryPath, "utf8"));
    const processed = registry.sources[source].lastProcessed;
    assert.equal(registry.sources[source].ocrPending, undefined);
    assert.equal(processed.ocrReviewStatus, "complete-with-limitations");
    assert.ok(processed.ocrManifestPath);
    const expected = { source, items: [{ itemId: "page-0002", page: 2, note: "Some letters remain unclear", hasReviewedText: true }] };
    assert.deepEqual(await service.getSourceUnresolvedPages(source), expected);
    // The real Python location map must also work with a pre-fix registry.
    delete processed.ocrManifestPath;
    await writeFile(registryPath, JSON.stringify(registry));
    assert.deepEqual(await service.getSourceUnresolvedPages(source), expected);
    const canonical = await readFile(join(root, processed.parsedTextPath), "utf8");
    assert.match(canonical, /Previously reviewed page/);
    assert.match(canonical, /Verified readable portion/);
    assert.deepEqual(await readFile(sourcePath), original);
    const log = await readFile(environment.FAKE_AZURE_LOG!, "utf8");
    assert.equal(log.trim().split(/\r?\n/).length, 1, "unselected OCR is reused, not processed again");
    await submitFixturePageReview(service, source, "page-0002", "corrected", "User-completed full page transcription.");
    await runOcrSource(root, source, true, environment);
    const republished = JSON.parse(await readFile(registryPath, "utf8")).sources[source].lastProcessed;
    assert.equal(republished.ocrReviewStatus, "complete");
    assert.equal(republished.ocrUnresolvedCount, 0);
    assert.match(await readFile(join(root, republished.parsedTextPath), "utf8"), /User-completed full page transcription/);
    assert.notEqual(republished.canonicalTextSha256, processed.canonicalTextSha256);
    assert.deepEqual(await service.getSourceUnresolvedPages(source), { source, items: [] });
    await assert.rejects(submitFixturePageReview(service, source, "page-0002", "corrected", "overwrite completed page"), /already submitted/);
    assert.equal(await readFile(environment.FAKE_AZURE_LOG!, "utf8"), log, "resolution republishes without another OCR call");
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
    assert.match(extracted.text, /Party\s+Position/);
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
    assert.match(JSON.stringify(extracted.locations), /slide\[1\]\/part\[ppt\/notesSlides\//);
    assert.match(JSON.stringify(extracted.locations), /"unitKind":"slide"/);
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

test("a full source rescan preserves noncanonical registry data instead of migrating it", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-canonical-rescan-"));
  try {
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources", "existing.txt"), "Existing local source", "utf8");
    await processExistingBasicTextSources(root);

    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { sources: Record<string, unknown> };
    registry.sources["Sources/existing.txt"] = registry.sources["sources/existing.txt"]!;
    delete registry.sources["sources/existing.txt"];
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");

    const before = await readFile(registryPath);
    await assert.rejects(processExistingBasicTextSources(root), /Noncanonical registered source path/);
    assert.deepEqual(await readFile(registryPath), before);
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
  const reconciliationSource = await readFile("src/sources/sourceReconciliation.ts", "utf8");
  assert.match(extensionSource, /processExistingBasicTextSources\(existingRoot\.fsPath, sourceReconciliation\.registrationOptions\)/);
  assert.match(extensionSource, /pathExists\(path\.join\(existingRoot\.fsPath, "\.editorlm", "PROJECT_MAP\.md"\)\)/);
  assert.match(extensionSource, /sourceWatcher\.onDidCreate\(\(uri\) =>/);
  assert.match(extensionSource, /sourceWatcher\.onDidChange\(\(uri\) =>/);
  assert.match(extensionSource, /sourceWatcher\.onDidDelete\(\(uri\) =>/);
  assert.match(extensionSource, /scheduleSourceReconciliation\(uri, "upsert", provider, sourceReconciliation\)/);
  assert.match(extensionSource, /scheduleSourceReconciliation\(uri, "remove", provider, sourceReconciliation\)/);
  assert.match(reconciliationSource, /relativePath === "sources" \|\| relativePath\.startsWith\("sources\/"\)/);
  assert.match(reconciliationSource, /state\.run = state\.run/);
  assert.match(reconciliationSource, /processWatchedSourceChanges\(root\.fsPath, changes, /);
});

test("EditorLM contributes its setup and registration-status view in its own Activity Bar container", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    author?: string;
    vsce: { readmePath: string };
    activationEvents: string[];
    scripts: Record<string, string>;
    extensionDependencies: string[];
    extensionPack: string[];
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
  assert.deepEqual(manifest.contributes.views?.explorer, [
    { id: "editorlm.projects", name: "Projects", when: "editorlm.cloudProjectFolders && editorlm.projectListVisible" },
    { id: "editorlm.tags", name: "%editorlm.tags.viewName%", type: "webview", visibility: "collapsed", when: "isWorkspaceTrusted && editorlm.tagsReady" },
  ]);
  assert.equal(manifest.author, "Gilad Markman");
  assert.ok(manifest.activationEvents.includes("onStartupFinished"));
  assert.ok(manifest.activationEvents.includes("onUri"));
  assert.equal(manifest.extensionDependencies.includes("openai.chatgpt"), false);
  assert.equal(manifest.extensionDependencies.includes("mathematic.vscode-pdf"), false);
  assert.ok(!manifest.extensionDependencies.includes("KunalPathak.safe-pdf-viewer"));
  assert.ok(manifest.extensionDependencies.includes("editorlm.office-open-xml-viewer"));
  assert.ok(!manifest.extensionDependencies.includes("silurus.office-open-xml-viewer"));
  assert.ok(!manifest.extensionDependencies.includes("pdconsec.vscode-print"));
  assert.ok(!manifest.extensionDependencies.includes("editorlm.rtf-markdown-editor"));
  assert.ok(manifest.extensionPack.includes("pdconsec.vscode-print"));
  assert.ok(manifest.extensionPack.includes("editorlm.copilot-rtl"));
  assert.ok(manifest.extensionPack.includes("editorlm.email-reader"));
  assert.ok(!manifest.extensionPack.includes("VictorChen.email-reader"));
  assert.ok(manifest.extensionPack.includes("editorlm.rtf-markdown-editor"));
  assert.deepEqual(manifest.contributes.customEditors!.filter((editor: { viewType: string }) => editor.viewType === "editorlm.pdfView"), [{
    viewType: "editorlm.pdfView",
    displayName: "EditorLM PDF Viewer",
    selector: [{ filenamePattern: "*.pdf" }],
    priority: "default",
  }]);
  assert.equal(manifest.extensionDependencies.includes("imfing.office-viewer-vscode"), false);
  assert.match(manifest.scripts["package:vsix"], /vsce package/);
  assert.match(manifest.scripts["package:vsix"], /--no-dependencies/);
  assert.match(manifest.scripts["package:vsix"], /release\\candidates\\editorlm-/);
  assert.equal(manifest.scripts["install:local"], "node scripts/desktop-release-retired.cjs");
  assert.equal(manifest.dependencies?.["node-html-parser"], undefined);
  const vscodeIgnore = await readFile(".vscodeignore", "utf8");
  assert.doesNotMatch(vscodeIgnore, /^node_modules\/$/m);
  assert.doesNotMatch(vscodeIgnore, /^resources\/\*\*$/m);
  const builtInTemplate = await readFile(join("resources", "templates", "defaults", "Hebrew-Template.docx"));
  assert.deepEqual(builtInTemplate.subarray(0, 2), Buffer.from("PK"));
  assert.match(vscodeIgnore, /^installer\/$/m);
  assert.match(vscodeIgnore, /^release\/$/m);
  assert.match(vscodeIgnore, /^scripts\/$/m);
  assert.match(vscodeIgnore, /^python-requirements-dev\.txt$/m);
  const readme = await readFile("README.md", "utf8");
  assert.match(readme, /source-grounded writing/i);
  assert.match(readme, /Author:\*\* Gilad Markman/);
  assert.match(vscodeIgnore, /^README\.md$/m);
  assert.match(vscodeIgnore, /^media\/readme\/\*\*$/m);
  assert.equal(manifest.vsce.readmePath, "resources/guide/extension.md");
  const overview = await readFile(manifest.vsce.readmePath, "utf8");
  assert.match(overview, /Getting started with EditorLM/);
  assert.match(overview, /מתחילים לעבוד עם EditorLM/);
  assert.doesNotMatch(overview, /\.svg\b|<svg\b/i);
});

test("the canonical Windows installer opens one setup window and installs the adjacent VSIX", async () => {
  const installerBytes = await readFile("installer/Install-EditorLM.ps1");
  const installer = await readFile("installer/Install-EditorLM.ps1", "utf8");
  const runtimeRequirements = await readFile("installer/python-requirements-runtime.txt", "utf8");
  const ocrRuntimeManifest = JSON.parse(await readFile("installer/ocr-runtime-manifest.json", "utf8"));
  const generatedOcrTool = await readFile(join("resources", "project-shell", "tools", "ocr-source.py"), "utf8");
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
  assert.doesNotMatch(installer, /Set-WelcomeContent|WELCOME\.md|welcomeFilePath/);
  assert.doesNotMatch(installer, /ShowWindowAsync|StartContinuousHide|Close-EditorLmBootstrapWindow/);
  assert.match(installer, /function Install-ProfileExtension/);
  assert.match(installer, /\[switch\]\$Force/);
  assert.match(installer, /if \(\$Force\) \{\s*\$installArguments \+= "--force"/);
  assert.match(installer, /Install-PreparedPrint \$codeCommand/);
  const printPreparation = installer.slice(installer.indexOf("function Install-PreparedPrint("), installer.indexOf("function Prepare-ProfilePrint("));
  assert.ok(printPreparation.indexOf("prepare-print-vsix.py") < printPreparation.indexOf('Install-PreparedProfilePrint $CodeCommand $prepared'));
  assert.match(printPreparation, /['"]--user-data-dir['"]/);
  assert.match(printPreparation, /['"]--extensions-dir['"]/);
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
  assert.doesNotMatch(installer, /install_profile_extension.*openai\.chatgpt/);
  assert.doesNotMatch(installer, /mathematic\.vscode-pdf/);
  assert.match(installer, /silurus\.office-open-xml-viewer/);
  assert.match(installer, /pdconsec\.vscode-print/);
  const macInstaller = await readFile("installer/macos/Install-EditorLM.command", "utf8");
  assert.doesNotMatch(macInstaller, /install_profile_extension "\$CODE_COMMAND" "openai\.chatgpt"/);
  assert.doesNotMatch(macInstaller, /mathematic\.vscode-pdf/);
  assert.match(macInstaller, /install_profile_extension "\$CODE_COMMAND" "\$SCRIPT_DIR\/editorlm-office-0\.86\.5\.vsix" "EditorLM Office Viewer" force/);
  assert.ok(macInstaller.indexOf('"EditorLM Office Viewer" force') < macInstaller.indexOf('remove_legacy_profile_extension "$CODE_COMMAND" "silurus.office-open-xml-viewer"'));
  assert.ok(installer.indexOf('Install-ProfileExtension $codeCommand $officeVsix') < installer.indexOf('Remove-LegacyProfileExtension $codeCommand "silurus.office-open-xml-viewer"'));
  assert.match(installer, /Install-ProfileExtension \$codeCommand \$officeVsix "EditorLM Office Viewer" -Force\s+Assert-ProfileExtensionVersion \$codeCommand "editorlm.office-open-xml-viewer" "0\.86\.5"/);
  assert.match(macInstaller, /"EditorLM Office Viewer" force\s+verify_profile_extension_version "\$CODE_COMMAND" "editorlm.office-open-xml-viewer" "0\.86\.5"/);
  assert.match(macInstaller, /install_profile_extension "\$CODE_COMMAND" "\$PRINT_STAGE\/prepared-print\.vsix" "Print" force/);
  assert.ok(macInstaller.indexOf('"$SCRIPT_DIR/prepare-print-vsix.py"') < macInstaller.indexOf('install_profile_extension "$CODE_COMMAND" "$PRINT_STAGE/prepared-print.vsix"'));
  assert.match(installer, /Remove-LegacyProfileExtension \$codeCommand "imfing\.office-viewer-vscode"/);
  assert.match(installer, /Required extension '\$requiredExtension' was not verified/);
  assert.match(installer, /Start-Process/);
  assert.match(installer, /pythonVersion = "3\.12\.10"/);
  assert.match(installer, /pandocVersion = "3\.10\.2"/);
  assert.match(installer, /pandoc-3\.10\.2-windows-x86_64\.zip/);
  assert.match(installer, /52487FAAA63F8CEF5363D5A771097DA001228D61C6F44F32ED41B27A98C0278C/);
  assert.match(installer, /function Install-EditorLmPandocRuntime/);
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
    assert.match(installer, /function Install-EditorLmPdfRenderer/);
    assert.match(installer, /download\.documentfoundation\.org\/libreoffice\/stable/);
    assert.match(installer, /System32\\msiexec\.exe/);
    assert.doesNotMatch(installer, /Get-Command "winget\.exe"/);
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
  assert.match(installerDefinition, /The diagnostic log could not be read/);
  assert.match(installerDefinition, /npbstMarquee/);
  assert.match(installerDefinition, /CreateInputOptionPage/);
  assert.match(installerDefinition, /UsageConsentPage\.Values\[0\]/);
  assert.match(installerDefinition, /UsageConsentPage\.Values\[1\]/);
  assert.match(installerDefinition, /localToolsAccepted/);
  assert.match(installerDefinition, /editorLmTokenCostsAccepted/);
  assert.match(installerDefinition, /"hosts": \{\}/);
  assert.match(installerDefinition, /Allow EditorLM local tools/);
  assert.match(installerDefinition, /Follow progress in this installer\. VS Code opens in the background/);
  assert.match(installerDefinition, /When setup asks you to continue in VS Code, review any Restricted Mode \/ Trust prompt/);
  assert.match(installer, /waiting_for_trust/);
  assert.doesNotMatch(installer, /security\.workspace\.trust\.emptyWindow/);
  assert.doesNotMatch(installer, /[^\x00-\x7F]/);
  assert.doesNotMatch(installerDefinition, /SingleWindowPrototype|Install-EditorLM-SingleWindow/);
  const postInstallBody = installerDefinition.slice(installerDefinition.indexOf("procedure CurStepChanged"));
  const launch = postInstallBody.indexOf("ExecAndLogOutput(ExpandConstant");
  assert.ok(launch >= 0 && postInstallBody.indexOf("SaveUsageConsent();") >= 0
    && postInstallBody.indexOf("SaveUsageConsent();") < launch);
  assert.match(installerDefinition, /usage-consent\.json/);
  assert.match(installerDefinition, /function InitializeSetup\(\): Boolean;/);
  assert.match(installerDefinition, /if WizardSilent then/);
  assert.match(installerDefinition, /Silent installation is not supported because EditorLM requires two usage acknowledgements/);
  assert.match(installerDefinition, /Result := False;/);
});

test("the canonical Windows installer verifies activation and keeps Workspace Trust enabled", async () => {
  const installer = await readFile("installer/Install-EditorLM.ps1", "utf8");
  const extension = await readFile("src/extension.ts", "utf8");
  const microsoftWelcome = await readFile("src/ui/microsoftWelcome.ts", "utf8");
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
  assert.match(installer, /activation did not finish within 60 minutes/);
  assert.doesNotMatch(installer, /Start-Sleep -Seconds 2/);
  assert.doesNotMatch(installer, /security\.workspace\.trust\.enabled/);
  assert.match(extension, /readPendingInstallerActivationRequest\(undefined, undefined,/);
  assert.match(extension, /removePendingInstallerActivationRequest\(\)/);
  assert.match(extension, /closeInstallerTabs\(\)/);
  assert.match(extension, /accountState !== "active"/);
  const cleanup = extension.slice(extension.indexOf("async function closeInstallerTabs("), extension.indexOf("async function openWelcomeIfNeeded("));
  assert.doesNotMatch(cleanup, /\.dispose\(|activeWelcomePanel|closeCapabilitySetup\(/);
  assert.match(cleanup, /if \(tab\.isDirty\) return false/);
  const activation = extension.slice(extension.indexOf("async function handlePendingInstallerActivation("), extension.indexOf("async function reloadCodexForChangedMcpRegistration("));
  assert.match(activation, /else\s*\{\s*await openWelcomeIfNeeded\(accountService, provider\)/);
  assert.match(extension, /"EditorLM", "WELCOME\.md"/);
  assert.match(microsoftWelcome, /tab\.label === "Welcome"/);
  assert.match(extension, /writeInstallerActivationReceipt\(installerActivation\)/);
  assert.deepEqual(manifest.activationEvents, ["workspaceContains:.editorlm/PROJECT_MAP.md", "onStartupFinished", "onCommand:editorlm.openPreviewPdfPage", "onUri"]);
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, true);
  assert.equal(manifest.scripts["package:installer"], "node scripts/desktop-release-retired.cjs");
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
    assert.match(installer, /PANDOC_VERSION="3\.10\.2"/);
    assert.match(installer, /install_pandoc_runtime/);
    assert.match(installer, /pandoc-\$PANDOC_VERSION-arm64-macOS\.zip/);
    assert.match(installer, /pandoc-\$PANDOC_VERSION-x86_64-macOS\.zip/);
    assert.match(installer, /install_libreoffice_renderer/);
    assert.match(installer, /LibreOffice_\$\{LIBREOFFICE_VERSION\}_MacOS_aarch64\.dmg/);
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
  assert.doesNotMatch(installer, /install_profile_extension.*openai\.chatgpt/);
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
  assert.match(installer, /deadline=\$\(\(SECONDS \+ 3600\)\)/);
  assert.match(installer, /did not confirm activation in the open window within 60 minutes/);
  assert.match(installer, /ACTION REQUIRED: APPROVE RESTRICTED MODE/);
  assert.match(installer, /SETUP WILL NOT CONTINUE UNTIL YOU APPROVE TRUST/);
  assert.doesNotMatch(installer, /\uFFFD/); // macOS supports UTF-8 Hebrew permission guidance.
  assert.match(installer, /"schemaVersion": 1, "nonce": sys\.argv\[2\], "activated": True/);
  const execution = installer.slice(installer.lastIndexOf('VSCODE_APP="$(install_vscode_if_needed)"'));
  assert.ok(execution.indexOf('ensure_profile "$VSCODE_APP" "$CODE_COMMAND"') > execution.indexOf("install_libreoffice_renderer"));
  assert.ok(execution.indexOf("install_python_runtime") < execution.indexOf('install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-office-0.86.5.vsix"'));
  assert.ok(execution.indexOf("initialize_editorlm_activation_request") < execution.indexOf('install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix"'));
  assert.ok(execution.indexOf('install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix"') < execution.indexOf("wait_for_editorlm_activation"));
  assert.ok(installer.indexOf('"localToolsAccepted": true') >= 0);
  assert.ok(installer.indexOf('"localToolsAccepted": true') < installer.indexOf('VSCODE_APP="$(install_vscode_if_needed)"'));
  assert.match(consent, /NSSwitchButton/g);
  assert.match(consent, /localTools\.state/);
  assert.match(consent, /tokens\.state/);
  assert.match(readme, /not yet signed or notarized/);
  assert.match(readme, /one EditorLM VS Code window/);
  assert.match(builder, /0o100755/);
  assert.match(builder, /create_system = 3/);
  assert.equal(manifest.scripts["package:macos"], "node scripts/desktop-release-retired.cjs");
  assert.equal(manifest.scripts["package:release"], "node scripts/desktop-release-retired.cjs");
  assert.equal(manifest.scripts["package:release"], "node scripts/desktop-release-retired.cjs");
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
  assert.match(needsConsent, /Allow EditorLM's local tools/);
  assert.doesNotMatch(needsConsent, /ChatGPT|Codex uses/);
  assert.match(needsConsent, /Embedding and semantic search use my EditorLM token allowance/);
  assert.match(needsConsent, /trial allowance and expiry are shown on the EditorLM website/);
  assert.doesNotMatch(needsConsent, /2,000,000 tokens/);
  assert.match(needsConsent, /Codex or Claude subscriptions are paid separately/);
  assert.match(needsConsent, /data-command="accept-usage-consent" disabled/);
  assert.doesNotMatch(needsConsent, /Register or Sign In to EditorLM/);

  const signedOut = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out" });
  assert.match(signedOut, /Sign in to get started/);
  assert.match(signedOut, /data-sign-in-command="editorlm-sign-in"/);
  assert.doesNotMatch(signedOut, /type="email"/);
  assert.match(signedOut, /Sign in/);
  assert.match(signedOut, /EditorLM website/);
  assert.doesNotMatch(signedOut, /native|initialize|semantic|connection approval/);
  assert.doesNotMatch(signedOut, /Open or Create Project Folder/);

  const opened = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out", signInForm: { opened: true } });
  assert.match(opened, /Continue sign-in in your browser/);
  assert.match(opened, /keep this window open/);
  assert.doesNotMatch(opened, /Email hasn’t arrived|Send another email|type="email"/);
  const pending = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "invited" });
  assert.match(pending, /Your account is awaiting access/);
  assert.doesNotMatch(pending, /data-sign-in-command=/);

  const noFolder = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "active" });
  assert.match(noFolder, /Let’s set up your project/);
  assert.match(noFolder, /data-command="open-setup">Continue setup/);
  assert.match(noFolder, /Open an existing folder/);
  assert.match(noFolder, /data-command="guide-open-folder"/);
  assert.match(noFolder, /Ask the agent how to continue/);
  assert.doesNotMatch(noFolder, /Set Up EditorLM Project/);

  const needsSetup = getWelcomeHtml({ workspaceOpen: true, initialized: false, accountState: "active" });
  assert.match(needsSetup, /Set up this folder/);
  assert.match(needsSetup, /data-command="open-setup">Continue setup/);
  assert.doesNotMatch(needsSetup, /Open or Create Project Folder/);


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
  assert.match(html, /<button class="primary" data-command="open-setup">Settings<\/button>/);
  assert.doesNotMatch(html, /Ask the agent how to continue/);

  assert.doesNotMatch(html, /set-conversation|set-artifact|create-project/);
});

test("the EditorLM panel sends missing installer consent back to the setup page", () => {
  const html = getEditorLmPanelHtml({ initialized: false, usageConsentAccepted: false });
  assert.match(html, /data-command="open-welcome">Review Usage Terms/);
  assert.doesNotMatch(html, /Set Up EditorLM Project|Ask the agent how to continue/);
});

test("the EditorLM panel offers capability choices before a project folder", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "active",
    primaryAction: "open-setup",
  });
  assert.match(html, /data-command="open-setup">Settings/);
  assert.doesNotMatch(html, /Open or Create Project Folder/);
});

test("starting setup routes to capability onboarding", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const setup = source.slice(source.indexOf("async startSetup()"), source.indexOf("async startSignIn("));
  assert.match(setup, /editorlm\.manageCapabilities/);
});

test("an unconfigured hosted account does not leak a boolean into the panel", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    accountState: "unconfigured",
    primaryAction: "open-setup",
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
  // Owner-approved compact panel (2026-11-27): still the first, emphasized block, on the brand background.
  assert.match(html, /\.agent-direction \{ background: linear-gradient\(/);
  assert.ok(html.indexOf('class="agent-direction"') < html.indexOf('class="footer-actions"'));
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
  assert.doesNotMatch(html, /404: missing function/);
  assert.match(html, /Retry connection/);
  assert.doesNotMatch(html, /waiting for a beta invitation/);
});

test("the EditorLM panel directs sign-in to the website", () => {
  const html = getEditorLmPanelHtml({ initialized: false, accountState: "signed-out", signInForm: { opened: true } });
  assert.match(html, /Continue sign-in in your browser/);
  assert.match(html, /keep this window open/);
  assert.doesNotMatch(html, /Send another email|type="email"/);
});

test("the panel switches the interface only and leaves project languages to settings", () => {
  const html = getEditorLmPanelHtml({ initialized: false, primaryAction: "open-setup" });
  assert.match(html, /Settings/);
  assert.match(html, /<select[^>]*id="interface-language"/);
  assert.doesNotMatch(html, /set-conversation|set-artifact|data-command="create-project"/);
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

  assert.match(html, /Source files<\/span><strong>2<\/strong>/);
  assert.match(html, /No built-in converter<\/span><strong>1<\/strong>/);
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
  assert.match(extensionSource, /executeCommand\("editorlm\.home\.focus"\)/);
  // Explorer may open only in response to the explicit Getting Started button.
  const explorerAction = 'else if (message?.command === "openExplorer") await vscode.commands.executeCommand("workbench.view.explorer");';
  assert.ok(extensionSource.includes(explorerAction));
  assert.doesNotMatch(extensionSource.replace(explorerAction, ""), /workbench\.view\.explorer|workbench\.action\.openView/);
  assert.match(extensionSource, /view\.show\(true\)/);
  assert.match(extensionSource, /refreshWelcomePanel\(accountService, provider\)/);
});

test("language setup uses the dedicated capability view", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const setup = source.slice(source.indexOf("async startSetup()"), source.indexOf("async startSignIn("));
  assert.match(setup, /editorlm\.manageCapabilities/);
  assert.match(setup, /const panel = activeWelcomePanel/);
  assert.match(setup, /activeWelcomePanel = undefined/);
  assert.match(setup, /"editorlm.manageCapabilities", panel/);
  const capabilitySource = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  assert.match(capabilitySource, /reusePanel \?\? vscode.window.createWebviewPanel/);
  assert.match(source, /if \(revealCapabilitySetup\(\)\) return/);
  assert.match(source, /if \(activeWelcomePanel !== panel\) return/);
});

test("registration does not inherit a saved setup language", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const provider = source.match(/const provider: EditorLmPanelProvider = new EditorLmPanelProvider\([^;]+;/)?.[0];
  assert.ok(provider);
  assert.doesNotMatch(provider, /globalState/);
  assert.match(provider, /getInterfaceLocale/);
  assert.match(source, /windowLocale\(context, getWorkspaceRoot\(\)\?\.fsPath, entryLocale\(\)/);
  assert.match(source, /private readonly interfaceLocale: \(\) => string = \(\) => "en"/);
});

test("no-folder startup opens EditorLM immediately and logout returns to registration without removing projects", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const registration = source.slice(source.indexOf('registerWebviewViewProvider("editorlm.home"'), source.indexOf("vscode.workspace.onDidChangeConfiguration", source.indexOf('registerWebviewViewProvider("editorlm.home"')));
  const compiled = await readFile("out/src/extension.js", "utf8");
  const start = compiled.indexOf("// Account/setup visibility"), end = compiled.indexOf("context.subscriptions.push", start);
  assert.ok(start >= 0 && end > start);
  for (const root of [undefined, {}]) {
    let calls = 0;
    runInNewContext(compiled.slice(start, end), {
      provider: {}, getWorkspaceRoot: () => root, focusEntryNavigation: async () => { calls++; },
    });
    assert.equal(calls, root ? 0 : 1, "immediate entry before account or catalog lookup");
  }
  assert.doesNotMatch(registration, /await accountService|await .*catalog/);
  const logout = source.slice(source.indexOf('registerCommand("editorlm.signOut"'), source.indexOf('registerCommand("editorlm.testEmbeddingGateway"'));
  assert.match(logout, /createSignOutAction\(/);
  assert.match(logout, /signOut: \(\) => \{\s*provider\.beginDesktopSignOut\(\);\s*return accountService\.signOut\(\);/);
  assert.match(logout, /closeCapabilitySetup\(\)/);
  assert.match(logout, /pendingCapabilitySetup", undefined/);
  assert.match(logout, /else await openWelcome\(accountService, provider\)/);
  assert.match(logout, /https:\/\/cloud\.editorlm\.com\/editorlm\/sign-out\?locale=/);
  assert.match(logout, /withProgress/);
  assert.doesNotMatch(logout, /fs\.(rm|unlink)|removeProject|deleteAccount/);
});

test("startup upgrades ignore folders that are not initialized EditorLM projects", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const startup = extensionSource.slice(extensionSource.indexOf("const existingRoot"), extensionSource.indexOf("const sourceWatcher"));
  assert.match(startup, /pathExists\(path\.join\(existingRoot\.fsPath, "\.editorlm", "PROJECT_MAP\.md"\)\)/);
  assert.match(startup, /if \(!initialized \|\| existingRoot\.fsPath !== getUsageWorkspaceRoot\(\) \|\| sourceReconciliation\.disposed\) return/);
  assert.ok(startup.indexOf("if (!initialized) return") < startup.indexOf("upgradeProjectEditorAssociations"));
});

test("EditorLM suppresses VS Code's built-in Welcome page by default", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  const microsoftWelcomeSource = await readFile("src/ui/microsoftWelcome.ts", "utf8");
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
  };

  assert.match(extensionSource, /suppressMicrosoftWelcome\(\)/);
  const selectFolder = extensionSource.indexOf("await provider.desktopStartup.selectFolder()");
  assert.ok(selectFolder >= 0);
  for (const writeSettings of ["void suppressMicrosoftWelcome()", "void initializeEditorLmChatSetting("]) {
    assert.ok(extensionSource.indexOf(writeSettings) > selectFolder, "the initial desktop folder switch must precede profile setting writes");
  }
  assert.match(extensionSource, /closeMicrosoftWelcomeTabs/);
  assert.match(microsoftWelcomeSource, /workbench\.update\("startupEditor", "none", vscode\.ConfigurationTarget\.Global\)/);
  assert.match(microsoftWelcomeSource, /vscode_getting_started/);
  assert.match(microsoftWelcomeSource, /TabInputWebview/);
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
  assert.equal(extensionSource.match(/registryPath, openEditorLmProjectFolder/g)?.length, 4);
  assert.match(extensionSource, /executeCommand\("editorlm.manageCapabilities", panel\)/);
  const openFolderHelper = extensionSource.slice(
    extensionSource.indexOf("async function openEditorLmProjectFolder"),
    extensionSource.indexOf("async function", extensionSource.indexOf("async function openEditorLmProjectFolder") + 1),
  );
  assert.match(openFolderHelper, /showOpenDialog/);
  assert.match(openFolderHelper, /canSelectFiles: false, canSelectFolders: true, canSelectMany: false/);
  assert.match(openFolderHelper, /if \(!selected\?\.length\) return false/);
  assert.match(openFolderHelper, /prepareSetupFolder\(folderPath, protectedPaths, homedir\(\), true, scope\)/);
  assert.match(openFolderHelper, /const scope = cloudProjectRoot\(process.platform, true, homedir\(\)\)/);
  assert.match(openFolderHelper, /getEditorLmOpenFolderCommand\(folder, Boolean\(cloudDocuments\)\)/);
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
  const capabilitySource = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  assert.match(capabilitySource, /!await hasUsageConsent\(\)/);
  assert.match(extensionSource, /acceptUsageConsent\(\)/);
  assert.match(bridgeSource, /usage_consent_required/);
  assert.match(bridgeSource, /allowanceWarningLevel/);
  assert.match(bridgeSource, /used 75% of your EditorLM token allowance/);
  assert.match(bridgeSource, /token allowance is used up/);
});

test("initialization creates the approved local project shell from packaged Markdown assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "English" });

    await Promise.all(defaultProjectFolders.map((folder) => stat(join(root, folder))));
    for (const optionalFolder of ["base", "examples", "templates", "draft", "deliverables", "sources/excluded", "sources/starter", "sources/examples", "sources/templates"]) {
      await assert.rejects(stat(join(root, optionalFolder)));
    }

    const agentsAsset = await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8");
    assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), agentsAsset);
    assert.match(agentsAsset, /get_project_workflow/);
    const workflowAsset = await readFile(join("gateway", "skill-service", "workflow", "WORKFLOW.md"), "utf8");
    assert.match(workflowAsset, /PROJECT_SETTINGS\.md/);
    assert.match(workflowAsset, /Write before preparation finishes only on a direct request/);
    assert.match(workflowAsset, /Do not invent facts or evidence/);
    assert.match(workflowAsset, /temporary material in `\.editorlm\/tmp\//);

    const settings = await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8");
    assert.match(settings, /^conversation_language: he\r?$/m);
    assert.match(settings, /^artifact_language: en\r?$/m);
    assert.match(settings, /^layout_version: 2\r?$/m);
    assert.match(settings, /Write every response to the user in Hebrew/);

    const mapAsset = await readFile(join("resources", "project-shell", "PROJECT_MAP.md"), "utf8");
    assert.equal(
      await readFile(join(root, ".editorlm", "PROJECT_MAP.md"), "utf8"),
      renderManagedAsset(mapAsset, 2) + capabilityMapSection(await readProjectCapabilities(root)),
    );
    await assert.rejects(stat(join(root, "PROJECT_MAP.md")));

    for (const skillName of managedSkillNames.filter(name => !name.startsWith("medical-"))) {
      const source = await readFile(join("resources", "project-shell", "skills", "stubs", skillName, "SKILL.md"), "utf8");
      const installed = await readFile(join(root, ".agents", "skills", `editorlm-${skillName}`, "SKILL.md"), "utf8");
      assert.equal(installed, source + "\n" + guidanceCodeModeHint.trim() + "\n");
      assert.match(installed, new RegExp(`^name: editorlm-${skillName}$`, "m"));
      assert.match(installed, /Call the MCP tool `get_skill`/);
    }
    await assert.rejects(access(join(root, ".editorlm", "skills", "defaults")));
    await assert.rejects(access(join(root, ".editorlm", "tools", "README.md")));

    const initializerSource = await readFile("src/project/projectInitializer.ts", "utf8");
    assert.doesNotMatch(initializerSource, /function buildDefaultSkill/);
    assert.doesNotMatch(initializerSource, /function buildProjectAgents/);
    assert.doesNotMatch(initializerSource, /function buildToolsReadme/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("VSIX packaging includes the managed project-shell asset tree", async () => {
  const ignoreRules = await readFile(".vscodeignore", "utf8");
  assert.doesNotMatch(ignoreRules, /^resources\/project-shell\/\*\*$/m);
  await Promise.all([
    stat(join("resources", "project-shell", "AGENTS.md")),
    stat(join("resources", "project-shell", "PROJECT_MAP.md")),
    ...managedSkillNames.map((name) => stat(join("resources", "project-shell", "skills", "stubs", name, "SKILL.md"))),
  ]);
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

test("an existing project map is replaced by the packaged navigation asset", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const mapPath = join(root, ".editorlm", "PROJECT_MAP.md");
    await writeFile(mapPath, "# Existing map\n\nKeep this text.\n", "utf8");

    await refreshManagedProjectShell(root);

    const asset = await readFile(join("resources", "project-shell", "PROJECT_MAP.md"), "utf8");
    assert.equal(await readFile(mapPath, "utf8"), renderManagedAsset(asset, 2) + capabilityMapSection(await readProjectCapabilities(root)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("upgrading an existing project replaces the legacy router and archives it once", async () => {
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
    await adoptManagedTestRouter(root);

    await refreshManagedProjectShell(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.equal(agents, await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"));
    assert.match(await readFile(join(root, ".editorlm", "migrations", "AGENTS.legacy.md"), "utf8"), /Keep this text/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project replaces local workflow bodies with native skill envelopes", async () => {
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
    await adoptManagedTestRouter(root);
    await refreshManagedProjectShell(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.equal(agents, await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"));
    assert.doesNotMatch(agents, /\| Action \| Default skill \||Agent Workflow|Resolve Unclear Sources/);
    for (const skillName of managedSkillNames.filter(name => !name.startsWith("medical-"))) {
      const envelope = await readFile(join(root, ".agents", "skills", `editorlm-${skillName}`, "SKILL.md"), "utf8");
      assert.match(envelope, new RegExp(`^name: editorlm-${skillName}$`, "m"));
      assert.match(envelope, new RegExp(`get_skill.+editorlm-${skillName}`));
      assert.doesNotMatch(envelope, /Choose exactly one complete route|Always complete structural validation|candidate percentage/);
    }
    await assert.rejects(access(join(root, ".editorlm", "skills", "defaults")));
    const manifest = JSON.parse(await readFile(join(root, ".editorlm", "state", "managed-skill-stubs.json"), "utf8")) as { skills: unknown[] };
    assert.equal(manifest.skills.length, managedSkillNames.filter(name => !name.startsWith("medical-")).length);
    await stat(join(root, ".editorlm", "templates", "defaults", "Hebrew-Template.docx"));
    await stat(join(root, ".editorlm", "tools", "html_source.py"));
    await stat(join(root, ".editorlm", "tools", "extract-source.py"));
    await assert.rejects(access(join(root, ".editorlm", "tools", "README.md")));
    await stat(join(root, ".editorlm", "tools", "ocr-source.py"));
    await assert.rejects(stat(join(root, ".editorlm", "tools", "build_hebrew_docx.py")), { code: "ENOENT" });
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
    await adoptManagedTestRouter(root);

    await refreshManagedProjectShell(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    const log = await readFile(join(root, ".editorlm", "WORK_LOG.md"), "utf8");
    assert.equal(agents, await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"));
    assert.match(agents, /get_project_workflow/);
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
    const sharedPath = join(root, ".editorlm", "tools", "pdf_text.py");
    const tablePath = join(root, ".editorlm", "tools", "pdf_tables.py");
    await rm(sharedPath);
    await rm(tablePath);
    const registryPath = join(root, ".editorlm", "state", "source-registry.json");
    await writeFile(join(root, "sources", "existing.txt"), "Existing canonical source");
    await processBasicTextSource(root, "sources/existing.txt");
    const previous = await readFile(registryPath, "utf8");
    const lockHelperPath = join(root, ".editorlm", "tools", "registry_state.py");
    await writeFile(lockHelperPath, "# old lock helper\n", "utf8");

    await refreshManagedProjectShell(root);

    const extractor = await readFile(extractorPath, "utf8");
    assert.match(extractor, /from pdf_text import PdfTextExtractor/);
    assert.equal(await readFile(sharedPath, "utf8"), await readFile(join("resources", "project-shell", "tools", "pdf_text.py"), "utf8"));
    assert.equal(await readFile(tablePath, "utf8"), await readFile(join("resources", "project-shell", "tools", "pdf_tables.py"), "utf8"));
    assert.equal(await readFile(registryPath, "utf8"), previous);
    assert.doesNotMatch(extractor, /old generated extractor/);
    assert.equal(await readFile(lockHelperPath, "utf8"), await readFile(join("resources", "project-shell", "tools", "registry_state.py"), "utf8"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing Hebrew project migrates its response directive to project settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await mkdir(join(root, ".editorlm", "skills", "defaults", "source-processing"), { recursive: true });
    await writeFile(
      join(root, "AGENTS.md"),
      "# User instructions\n\n- Converse with the user in: Hebrew\n",
      "utf8",
    );
    await writeFile(join(root, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md"), "# Source Processing\n", "utf8");
    await adoptManagedTestRouter(root);

    await refreshManagedProjectShell(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    const skill = await readFile(join(root, ".agents", "skills", "editorlm-source-processing", "SKILL.md"), "utf8");
    const settings = await readFile(join(root, ".editorlm", "PROJECT_SETTINGS.md"), "utf8");
    assert.equal(agents, await readFile(join("resources", "project-shell", "AGENTS.md"), "utf8"));
    assert.match(settings, /^conversation_language: he\r?$/m);
    assert.match(settings, /Write every response to the user in Hebrew/);
    assert.match(skill, /^name: editorlm-source-processing$/m);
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


test("HTML extractor retirement removes only the known managed copy and preserves user edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-html-retirement-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const retired = join(root, ".editorlm", "tools", "extract-html.py");
    await assert.rejects(stat(retired), { code: "ENOENT" });
    await assert.rejects(stat(join("resources", "project-shell", "tools", "extract-html.py")), { code: "ENOENT" });
    const originals = await Promise.all(["retired-html-extractor.py.gz", "retired-html-extractor-17a88c91.py.gz", "retired-html-extractor-07b31c97.py.gz"].map(async name => gunzipSync(await readFile(join("test", "fixtures", name))).toString("utf8")));
    const original = originals[0]!;
    for (const content of originals.flatMap(value => [value, value.replace(/\n/g, "\r\n")])) {
      await writeFile(retired, content);
      await refreshManagedTools(root);
      await assert.rejects(stat(retired), { code: "ENOENT" });
    }
    const edited = original + "\n# User-authored addition\n";
    await writeFile(retired, edited);
    await refreshManagedTools(root);
    assert.equal(await readFile(retired, "utf8"), edited);
    await refreshManagedTools(root);
    assert.equal(await readFile(retired, "utf8"), edited);
    await stat(join(root, ".editorlm", "tools", "html_source.py"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
