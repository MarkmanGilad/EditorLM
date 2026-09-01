import { access, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { defaultProjectFolders } from "../core/projectWorkflow.js";
import { readProjectLayoutVersion, type ProjectLayoutVersion } from "../core/projectLayout.js";
import { readProjectSettings, writeProjectSettings } from "../core/projectSettings.js";
import { refreshManagedProjectAssets, refreshManagedProjectMap } from "./projectAssets.js";
import { applyProjectFileVisibility } from "./projectFileVisibility.js";
import { buildEvidencePdfTool } from "./evidencePdfTool.js";
import { buildFinalizeDocumentTool } from "./finalizeDocumentTool.js";
import { buildHebrewDocxTool } from "./hebrewDocxTool.js";
import { buildOcrSourceScript } from "./ocrSourceTool.js";
import { buildSourceExtractorScript } from "./sourceExtractor.js";
import { buildProjectLayoutPythonTool } from "./projectLayoutTool.js";
import { buildWordFinalizeTool } from "./wordFinalizeTool.js";

export interface ProjectLanguages {
  conversation: string;
  artifact: string;
}

const managedDocxTemplates = ["Hebrew-Template.docx", "Hebrew-Template.dotx"] as const;

export async function initializeProject(
  rootPath: string,
  languages: ProjectLanguages,
): Promise<void> {
  const projectAlreadyInitialized = await pathExists(join(rootPath, "AGENTS.md"));
  const layoutVersion: ProjectLayoutVersion = projectAlreadyInitialized ? await readProjectLayoutVersion(rootPath) : 2;
  await Promise.all(
    defaultProjectFolders.filter((folder) => layoutVersion === 2 || folder !== "work").map((folder) => mkdir(join(rootPath, folder), { recursive: true })),
  );
  await ensureEditorLmGitIgnore(rootPath);
  await writeProjectSettings(rootPath, {
    conversation: requireLanguage(languages.conversation),
    artifact: requireLanguage(languages.artifact),
    layoutVersion,
  });
  await removeLegacyProjectSettings(rootPath);

  await Promise.all([
    refreshManagedProjectAssets(rootPath, layoutVersion, { archiveLegacyRouter: projectAlreadyInitialized }),
    writeIfMissing(join(rootPath, ".editorlm", "WORK_LOG.md"), buildWorkLog()),
    writeIfMissing(join(rootPath, ".editorlm", "tools", "extract-html.py"), buildHtmlExtractorScript()),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-source.py"), buildSourceExtractorScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "ocr-source.py"), buildOcrSourceScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "build-evidence-pdf.py"), buildEvidencePdfTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "finalize-document.py"), buildFinalizeDocumentTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "build_hebrew_docx.py"), buildHebrewDocxTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "finalize-word.py"), buildWordFinalizeTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "project_layout.py"), buildProjectLayoutPythonTool(), "utf8"),
    refreshManagedDocxTemplates(rootPath),
    refreshManagedImpairmentSchedule(rootPath),
    mkdir(join(rootPath, ".editorlm", "skills", "user"), { recursive: true }),
    writeWorkspaceSettings(rootPath, projectAlreadyInitialized ? "preserve" : "clean"),
  ]);
}

export async function restoreEditorLmWorkflowDefaults(rootPath: string): Promise<void> {
  const settings = await ensureProjectSettings(rootPath);
  const layoutVersion = settings.layoutVersion;
  await Promise.all(
    defaultProjectFolders.filter((folder) => layoutVersion === 2 || folder !== "work").map((folder) => mkdir(join(rootPath, folder), { recursive: true })),
  );
  await ensureEditorLmGitIgnore(rootPath);
  await Promise.all([
    refreshManagedProjectAssets(rootPath, layoutVersion, { archiveLegacyRouter: true }),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-html.py"), buildHtmlExtractorScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-source.py"), buildSourceExtractorScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "ocr-source.py"), buildOcrSourceScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "build-evidence-pdf.py"), buildEvidencePdfTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "finalize-document.py"), buildFinalizeDocumentTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "build_hebrew_docx.py"), buildHebrewDocxTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "finalize-word.py"), buildWordFinalizeTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "project_layout.py"), buildProjectLayoutPythonTool(), "utf8"),
    refreshManagedDocxTemplates(rootPath),
    refreshManagedImpairmentSchedule(rootPath),
    mkdir(join(rootPath, ".editorlm", "skills", "user"), { recursive: true }),
    writeWorkspaceSettings(rootPath, "preserve"),
  ]);
}

async function readProjectLanguages(rootPath: string): Promise<ProjectLanguages> {
  const current = await readProjectSettings(rootPath);
  if (current) return { conversation: current.conversation, artifact: current.artifact };
  try {
    const saved = JSON.parse(await readFile(join(rootPath, ".editorlm", "state", "project-settings.json"), "utf8")) as Partial<ProjectLanguages>;
    if (isLanguage(saved.conversation) && isLanguage(saved.artifact)) {
      return { conversation: saved.conversation, artifact: saved.artifact };
    }
  } catch {
    // Older projects do not have a settings record; recover their visible language policy below.
  }

  try {
    const agents = await readFile(join(rootPath, "AGENTS.md"), "utf8");
    const conversation = agents.match(/^- Converse with the user in: (English|Hebrew)$/m)?.[1];
    const artifact = agents.match(/^- Create or substantially rewrite project artifacts in: (English|Hebrew)$/m)?.[1];
    if (isLanguage(conversation)) {
      return { conversation, artifact: isLanguage(artifact) ? artifact : "English" };
    }
  } catch {
    // Default to English when no previous EditorLM language policy can be recovered.
  }
  return { conversation: "English", artifact: "English" };
}

async function ensureProjectSettings(rootPath: string) {
  const current = await readProjectSettings(rootPath);
  if (current) return current;
  const languages = await readProjectLanguages(rootPath);
  const settings = {
    conversation: requireLanguage(languages.conversation),
    artifact: requireLanguage(languages.artifact),
    layoutVersion: await readProjectLayoutVersion(rootPath),
  };
  await writeProjectSettings(rootPath, settings);
  await removeLegacyProjectSettings(rootPath);
  return settings;
}

async function removeLegacyProjectSettings(rootPath: string): Promise<void> {
  await rm(join(rootPath, ".editorlm", "state", "project-settings.json"), { force: true });
}

function isLanguage(value: unknown): value is "English" | "Hebrew" {
  return value === "English" || value === "Hebrew";
}

function requireLanguage(value: string): "English" | "Hebrew" {
  if (isLanguage(value)) return value;
  throw new Error("EditorLM project language must be English or Hebrew.");
}

export async function migrateProjectMapName(rootPath: string): Promise<void> {
  // Existing projects retain their visible legacy layout. New projects use the
  // compact layout created by initializeProject; a future migration must be
  // previewed and explicitly confirmed by the user.
  void rootPath;
}

export async function refreshProjectMap(rootPath: string): Promise<void> {
  const layoutVersion = await readProjectLayoutVersion(rootPath);
  await refreshManagedProjectMap(rootPath, layoutVersion);
}

export async function upgradeProjectEditorAssociations(rootPath: string): Promise<void> {
  await writeWorkspaceSettings(rootPath, "preserve");
}

export async function upgradeProjectSubjectStartGuidance(rootPath: string): Promise<void> {
  const settings = await ensureProjectSettings(rootPath);
  await refreshManagedProjectAssets(rootPath, settings.layoutVersion, { archiveLegacyRouter: true });
  await refreshManagedDocxTemplates(rootPath);
  await refreshManagedImpairmentSchedule(rootPath);
  await writeIfMissing(join(rootPath, ".editorlm", "WORK_LOG.md"), buildWorkLog());
  await upgradeWorkLogTemplate(rootPath);
  await Promise.all([
    writeFile(join(rootPath, ".editorlm", "tools", "extract-html.py"), buildHtmlExtractorScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-source.py"), buildSourceExtractorScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "ocr-source.py"), buildOcrSourceScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "build-evidence-pdf.py"), buildEvidencePdfTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "finalize-document.py"), buildFinalizeDocumentTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "build_hebrew_docx.py"), buildHebrewDocxTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "finalize-word.py"), buildWordFinalizeTool(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "project_layout.py"), buildProjectLayoutPythonTool(), "utf8"),
    mkdir(join(rootPath, ".editorlm", "skills", "user"), { recursive: true }),
  ]);
  await ensureEditorLmGitIgnore(rootPath);
}

async function ensureEditorLmGitIgnore(rootPath: string): Promise<void> {
  const ignorePath = join(rootPath, ".gitignore");
  let content = "";
  try {
    content = await readFile(ignorePath, "utf8");
  } catch (error: unknown) {
    if (!isNotFound(error)) throw error;
  }
  const alreadyIgnored = content.split(/\r?\n/).some((line) => {
    const normalized = line.trim().replace(/^\//, "").replace(/\*\*$/, "").replace(/\/+$/, "");
    return normalized === ".editorlm";
  });
  if (alreadyIgnored) return;
  const prefix = content.length === 0 ? "" : content.endsWith("\n") ? "\n" : "\n\n";
  await writeFile(ignorePath, `${content}${prefix}# EditorLM local project state\n.editorlm/\n`, "utf8");
}

async function upgradeWorkLogTemplate(rootPath: string): Promise<void> {
  const logPath = join(rootPath, ".editorlm", "WORK_LOG.md");
  let content: string;
  try {
    content = await readFile(logPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }

  const updated = content.replace(
    /^Short handoff record for Codex and the user\..*$/m,
    "Short handoff record maintained by Codex for the user. Add one concise entry after a meaningful project-artifact change; do not log ordinary chat turns or automatic source-registration events.",
  );
  if (updated !== content) {
    await writeFile(logPath, updated, "utf8");
  }
}

async function refreshManagedDocxTemplates(rootPath: string): Promise<void> {
  const targetDirectory = join(rootPath, ".editorlm", "templates", "defaults");
  await mkdir(targetDirectory, { recursive: true });
  await Promise.all(managedDocxTemplates.map((fileName) =>
    copyFile(
      join(__dirname, "..", "..", "..", "resources", "templates", "defaults", fileName),
      join(targetDirectory, fileName),
    ),
  ));
}

/**
 * Keep the legal schedule with the project rather than only in the extension
 * runtime.  This gives each initialized project a complete, inspectable local
 * copy of the supplied law and its structured navigation data.  It remains
 * managed EditorLM state and is deliberately hidden with the rest of
 * `.editorlm`.
 */
async function refreshManagedImpairmentSchedule(rootPath: string): Promise<void> {
  const sourceDirectory = join(__dirname, "..", "..", "..", "resources", "Law");
  const targetDirectory = join(rootPath, ".editorlm", "law", "impairment-schedule");
  await cp(sourceDirectory, targetDirectory, { recursive: true, force: true });
}

async function writeIfMissing(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, content, { encoding: "utf8", flag: "wx" });
  } catch (error: unknown) {
    if (isAlreadyExists(error)) {
      return;
    }
    throw error;
  }
}

function isAlreadyExists(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "EEXIST";
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function buildWorkLog(): string {
  return `# EditorLM Work Log

Short handoff record maintained by Codex for the user. Add one concise entry after a meaningful project-artifact change; do not log ordinary chat turns or automatic source-registration events.

## Entry format

### YYYY-MM-DD — Short step name

- Done: …
- Decisions/approvals: …
- Exceptions or open gaps: …
- Next: …
`;
}

async function writeWorkspaceSettings(rootPath: string, visibility: "clean" | "preserve"): Promise<void> {
  const settingsPath = join(rootPath, ".vscode", "settings.json");
  let existed = true;
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsPath, "utf8"));
    if (!isRecord(parsed)) return;
    settings = parsed;
  } catch (error: unknown) {
    if (!isNotFound(error)) return;
    existed = false;
  }

  const currentExclusions = isRecord(settings["files.exclude"])
    ? settings["files.exclude"]
    : {};
  const filesExclude = visibility === "clean" || !existed
    ? applyProjectFileVisibility(currentExclusions, "clean")
    : { ...currentExclusions };
  const currentAssociations = isRecord(settings["workbench.editorAssociations"])
    ? settings["workbench.editorAssociations"]
    : {};
  const migratedAssociations = Object.fromEntries(Object.entries(currentAssociations).map(([pattern, editor]) => {
    const replacements: Record<string, string> = {
      "office-viewer.docx": "ooxmlViewer.docxEditor",
      "office-viewer.xlsx": "ooxmlViewer.xlsxEditor",
      "office-viewer.pptx": "ooxmlViewer.pptxEditor",
    };
    return [pattern, typeof editor === "string" ? replacements[editor] ?? editor : editor];
  }));
  const editorAssociations = {
    "*.md": "vscode.markdown.preview.editor",
    "*.markdown": "vscode.markdown.preview.editor",
    "*.pdf": "editorlm.pdfView",
    "*.docx": "ooxmlViewer.docxEditor",
    "*.xlsx": "ooxmlViewer.xlsxEditor",
    "*.pptx": "ooxmlViewer.pptxEditor",
    ...migratedAssociations,
  };
  await mkdir(dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, `${JSON.stringify({
    ...settings,
    "files.exclude": filesExclude,
    "workbench.editorAssociations": editorAssociations,
    "ooxmlViewer.useGoogleFonts": settings["ooxmlViewer.useGoogleFonts"] ?? false,
    "ooxmlViewer.mcpServer.enabled": settings["ooxmlViewer.mcpServer.enabled"] ?? "never",
  }, null, 2)}\n`, "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildHtmlExtractorScript(): string {
  return `#!/usr/bin/env python
\"\"\"EditorLM local HTML/HTM extractor.\"\"\"

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from project_layout import require_evidence_source

try:
    from bs4 import BeautifulSoup
except ImportError as error:
    raise SystemExit(
        \"Beautiful Soup is required for HTML extraction. Ask before changing the Python environment.\"
    ) from error


BLOCK_TAGS = {\"h1\", \"h2\", \"h3\", \"h4\", \"h5\", \"h6\", \"p\", \"li\", \"blockquote\", \"pre\", \"table\"}
IGNORED_TAGS = (\"script\", \"style\", \"noscript\", \"template\")


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace(\"+00:00\", \"Z\")


def normalized_source_path(value):
    value = value.replace(\"\\\\\", \"/\")
    path = PurePosixPath(value)
    if path.is_absolute() or \"..\" in path.parts or len(path.parts) < 2 or path.parts[0] != \"sources\":
        raise ValueError(\"--source must be a relative file path beneath sources/.\")
    if path.suffix.lower() not in {\".html\", \".htm\"}:
        raise ValueError(\"--source must name an .html or .htm file.\")
    return path.as_posix()


def source_id(relative_path):
    stem = PurePosixPath(relative_path).stem
    slug = re.sub(r\"[^A-Za-z0-9]+\", \"-\", stem).strip(\"-\").lower() or \"source\"
    digest = hashlib.sha256(relative_path.encode(\"utf-8\")).hexdigest()[:12]
    return f\"{slug}--{digest}\"


def clean_text(value):
    return re.sub(r\"\\s+\", \" \", value).strip()


def text_with_links(element):
    text = clean_text(element.get_text(\" \", strip=True))
    links = []
    for anchor in element.find_all(\"a\", href=True):
        label = clean_text(anchor.get_text(\" \", strip=True)) or anchor[\"href\"]
        links.append(f\"[{label}]({anchor['href']})\")
    if links:
        return f\"{text} — Links: {', '.join(links)}\"
    return text


def append_block(lines, entries, source_location, kind, text):
    if not text:
        return
    if lines:
        lines.append(\"\")
    start = len(lines) + 1
    lines.extend(text.splitlines())
    entries.append({
        \"sourceLocation\": source_location,
        \"kind\": kind,
        \"parsedTextLineStart\": start,
        \"parsedTextLineEnd\": len(lines),
    })


def extract_html(source_path, relative_path):
    soup = BeautifulSoup(source_path.read_bytes(), \"html.parser\")
    for tag in soup.find_all(IGNORED_TAGS):
        tag.decompose()

    root = soup.body or soup
    lines = []
    entries = []
    title = clean_text(soup.title.get_text(\" \", strip=True)) if soup.title else \"\"
    if title:
        append_block(lines, entries, \"title[1]\", \"title\", f\"# {title}\")

    ordinals = {}
    for element in root.find_all(list(BLOCK_TAGS)):
        if element.find_parent(BLOCK_TAGS):
            continue
        tag_name = element.name.lower()
        ordinals[tag_name] = ordinals.get(tag_name, 0) + 1
        location = f\"{tag_name}[{ordinals[tag_name]}]\"
        if tag_name == \"table\":
            rows = element.find_all(\"tr\")
            for row_number, row in enumerate(rows, start=1):
                cells = row.find_all((\"th\", \"td\"), recursive=False)
                values = [text_with_links(cell) for cell in cells]
                append_block(
                    lines,
                    entries,
                    f\"{location}/row[{row_number}]\",
                    \"table-row\",
                    \" | \".join(values),
                )
            continue
        text = text_with_links(element)
        if tag_name.startswith(\"h\") and len(tag_name) == 2 and tag_name[1].isdigit():
            text = f\"{'#' * int(tag_name[1])} {text}\"
        elif tag_name == \"li\":
            text = f\"- {text}\"
        elif tag_name == \"blockquote\":
            text = f\"> {text}\"
        append_block(lines, entries, location, tag_name, text)

    if not lines:
        fallback = clean_text(root.get_text(\" \", strip=True))
        append_block(lines, entries, \"document[1]\", \"document\", fallback)
    parsed_text = \"\\n\".join(lines).strip() + \"\\n\"
    return parsed_text, entries


def read_registry(path):
    try:
        parsed = json.loads(path.read_text(encoding=\"utf-8\"))
        if parsed.get(\"schemaVersion\") == 1 and isinstance(parsed.get(\"sources\"), dict):
            return parsed
    except (FileNotFoundError, json.JSONDecodeError):
        pass
    return {\"schemaVersion\": 1, \"updatedAt\": \"1970-01-01T00:00:00Z\", \"sources\": {}}


def write_registry_and_log(project_root, registry, entry):
    state = project_root / \".editorlm\" / \"state\"
    state.mkdir(parents=True, exist_ok=True)
    registry[\"updatedAt\"] = utc_now()
    (state / \"source-registry.json\").write_text(json.dumps(registry, indent=2) + \"\\n\", encoding=\"utf-8\")
    with (state / \"processing-log.jsonl\").open(\"a\", encoding=\"utf-8\") as log:
        log.write(json.dumps(entry) + \"\\n\")


def main():
    parser = argparse.ArgumentParser(description=\"Extract one approved local HTML/HTM source for EditorLM.\")
    parser.add_argument(\"--project-root\", default=\".\", help=\"EditorLM project root (defaults to current folder).\")
    parser.add_argument(\"--source\", required=True, help=\"Relative HTML/HTM source path beneath sources/.\")
    args = parser.parse_args()

    project_root = Path(args.project_root).resolve()
    relative_path = normalized_source_path(args.source)
    require_evidence_source(project_root, relative_path)
    source_path = (project_root / Path(*PurePosixPath(relative_path).parts)).resolve()
    try:
        source_path.relative_to((project_root / \"sources\").resolve())
    except ValueError as error:
        raise SystemExit(\"--source must resolve inside sources/.\") from error
    if not source_path.is_file():
        raise SystemExit(f\"Source does not exist: {relative_path}\")

    registry_path = project_root / \".editorlm\" / \"state\" / \"source-registry.json\"
    registry = read_registry(registry_path)
    now = utc_now()
    try:
        parsed_text, entries = extract_html(source_path, relative_path)
        identifier = source_id(relative_path)
        artifact_directory = project_root / \".editorlm\" / \"processed\" / identifier
        artifact_directory.mkdir(parents=True, exist_ok=True)
        parsed_relative = f\".editorlm/processed/{identifier}/parsed-text.txt\"
        locations_relative = f\".editorlm/processed/{identifier}/location-map.json\"
        (project_root / Path(*PurePosixPath(parsed_relative).parts)).write_text(parsed_text, encoding=\"utf-8\")
        location_map = {
            \"schemaVersion\": 1,
            \"format\": \"html\",
            \"sourcePath\": relative_path,
            \"parsedTextPath\": parsed_relative,
            \"entries\": entries,
        }
        (project_root / Path(*PurePosixPath(locations_relative).parts)).write_text(
            json.dumps(location_map, indent=2) + \"\\n\", encoding=\"utf-8\"
        )
        stats = source_path.stat()
        registry[\"sources\"][relative_path] = {
            \"format\": \"html\",
            \"lastProcessed\": {
                \"sourceModifiedAtMs\": stats.st_mtime_ns / 1_000_000,
                \"sourceSizeBytes\": stats.st_size,
                \"processedAt\": now,
                \"processorVersion\": 1,
                \"kind\": \"html-extracted\",
                \"characterCount\": len(parsed_text),
                \"lineCount\": len(parsed_text.splitlines()),
                \"estimatedTokenCount\": max(1, (len(parsed_text) + 3) // 4) if parsed_text else 0,
                \"structuralUnitCount\": len(entries),
                \"parsedTextPath\": parsed_relative,
                \"locationMapPath\": locations_relative,
            },
            \"lastAttempt\": {\"at\": now, \"outcome\": \"processed\"},
        }
        write_registry_and_log(project_root, registry, {
            \"at\": now,
            \"operation\": \"html-extraction\",
            \"relativePath\": relative_path,
            \"outcome\": \"processed\",
            \"sourceSizeBytes\": stats.st_size,
        })
        print(f\"Extracted {relative_path} to {parsed_relative}\")
    except Exception as error:
        registry[\"sources\"][relative_path] = {
            \"format\": \"html\",
            \"lastAttempt\": {\"at\": now, \"outcome\": \"failed\", \"error\": str(error)},
        }
        write_registry_and_log(project_root, registry, {
            \"at\": now,
            \"operation\": \"html-extraction\",
            \"relativePath\": relative_path,
            \"outcome\": \"failed\",
            \"error\": str(error),
        })
        raise SystemExit(f\"EditorLM HTML extraction failed: {error}\") from error


if __name__ == \"__main__\":
    main()
`;
}
