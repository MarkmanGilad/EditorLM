import { assertProjectMigrationReady } from "./projectMigrationGate.js";
import { emptySourceRegistry, registryRelative } from "../sources/sourceRegistry.js";
import { access, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { processExistingBasicTextSources } from "../sources/basicProcessing.js";
import { defaultProjectFolders } from "../core/projectWorkflow.js";
import { readProjectLayoutVersion, type ProjectLayoutVersion } from "../core/projectLayout.js";
import { readProjectSettings, writeProjectSettings } from "../core/projectSettings.js";
import { projectLanguage, type ProjectLanguage } from "../core/languages.js";
import { refreshManagedProjectAssets, refreshManagedProjectMap, refreshManagedTools } from "./projectAssets.js";
import { applyEditorLmReadOnlyProtection, applyProjectFileVisibility } from "./projectFileVisibility.js";
import { readProjectCapabilitiesOptional } from "../capabilities/projectState.js";
import { ensureProjectIdentity } from "../usage/projectIdentity.js";

export interface ProjectLanguages {
  conversation: string;
  artifact: string;
  ocrLanguages?: string[];
}

const managedDocxTemplates = ["Hebrew-Template.docx", "Hebrew-Template.dotx"] as const;
const managedLawSourceFiles = [
  "DisabilityStatue.html",
  "SOURCE_VERSION",
] as const;
const legacyLocalLawSourceCopies = [
  "DisabilityStatue.pdf",
  "DisabilityStatue.docx",
  "DisabilityStatue.doc",
] as const;
const legacyLocalScheduleJson = [
  "chapter_description.json",
  "para_ids.json",
  "statute_no_disability.json",
  "statute_dict.json",
  "editorlm_manifest.json",
  "source_locators.json",
] as const;

export async function initializeProject(
  rootPath: string,
  languages: ProjectLanguages,
  options: { preserveSettings?: boolean } = {},
): Promise<void> {
  const hasProjectMap = await pathExists(join(rootPath, ".editorlm", "PROJECT_MAP.md"));
  if (hasProjectMap) await assertProjectMigrationReady(rootPath);
  const projectAlreadyInitialized = await pathExists(join(rootPath, "AGENTS.md"));
  const retainedSettings = options.preserveSettings ? await readProjectSettings(rootPath) : undefined;
  if (options.preserveSettings && !retainedSettings) throw Error("capability_settings_changed");
  const layoutVersion: ProjectLayoutVersion = retainedSettings?.layoutVersion ?? (projectAlreadyInitialized ? await readProjectLayoutVersion(rootPath) : 2);
  await Promise.all(
    defaultProjectFolders.filter((folder) => layoutVersion === 2 || folder !== "work").map((folder) => mkdir(join(rootPath, folder), { recursive: true })),
  );
  if (!hasProjectMap) {
    try { await writeFile(join(rootPath, registryRelative), JSON.stringify(emptySourceRegistry()) + "\n", { encoding: "utf8", flag: "wx" }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  // Usage-only identity: never replace an existing ID or make setup fail on observation storage.
  try { ensureProjectIdentity(rootPath); } catch { /* The independent usage collector reports storage errors. */ }
  await ensureEditorLmGitIgnore(rootPath);
  if (!options.preserveSettings) await writeProjectSettings(rootPath, {
    conversation: requireLanguage(languages.conversation),
    artifact: requireLanguage(languages.artifact),
    ocrLanguages: languages.ocrLanguages ?? ["eng", "heb"],
    layoutVersion,
  });
  await removeLegacyProjectSettings(rootPath);
  if (!projectAlreadyInitialized) await initializeCodexDefaults(rootPath);

  await Promise.all([
    refreshManagedProjectAssets(rootPath, layoutVersion, { archiveLegacyRouter: projectAlreadyInitialized }),
    writeIfMissing(join(rootPath, ".editorlm", "WORK_LOG.md"), buildWorkLog()),
    refreshManagedTools(rootPath),
    refreshManagedDocxTemplates(rootPath),
    mkdir(join(rootPath, "user Skills"), { recursive: true }),
    writeWorkspaceSettings(rootPath, projectAlreadyInitialized ? "preserve" : "clean"),
  ]);
  await processExistingBasicTextSources(rootPath);
}

// A project default, not a managed asset: never rewrite user choices on refresh/reset.
async function initializeCodexDefaults(rootPath: string): Promise<void> {
  const capabilities = await readProjectCapabilitiesOptional(rootPath);
  if (!capabilities?.hosts.includes("codex")) return;
  const directory = join(rootPath, ".codex");
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(join(directory, "config.toml"),
      'model = "gpt-6-astra"\nmodel_reasoning_effort = "low"\n', { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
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
    refreshManagedTools(rootPath),
    refreshManagedDocxTemplates(rootPath),
    mkdir(join(rootPath, "user Skills"), { recursive: true }),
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

function requireLanguage(value: string): ProjectLanguage {
  return projectLanguage(value);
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

export async function refreshManagedProjectShell(rootPath: string): Promise<void> {
  // A standalone instruction file must not create settings in an unconfigured folder.
  if (!await readProjectCapabilitiesOptional(rootPath)) return;
  const settings = await ensureProjectSettings(rootPath);
  await refreshManagedProjectAssets(rootPath, settings.layoutVersion, { archiveLegacyRouter: true });
  await refreshManagedDocxTemplates(rootPath);
  await writeIfMissing(join(rootPath, ".editorlm", "WORK_LOG.md"), buildWorkLog());
  await upgradeWorkLogTemplate(rootPath);
  await Promise.all([
    refreshManagedTools(rootPath),
    mkdir(join(rootPath, "user Skills"), { recursive: true }),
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

async function refreshManagedImpairmentSchedule(rootPath: string): Promise<void> {
  const sourceDirectory = join(__dirname, "..", "..", "..", "resources", "Law");
  const targetDirectory = join(rootPath, ".editorlm", "law", "impairment-schedule");
  await mkdir(targetDirectory, { recursive: true });
  await Promise.all(managedLawSourceFiles.map((fileName) =>
    copyFile(join(sourceDirectory, fileName), join(targetDirectory, fileName)),
  ));
  await Promise.all(legacyLocalLawSourceCopies.map((fileName) => rm(join(targetDirectory, fileName), { force: true })));
  await Promise.all(legacyLocalScheduleJson.map((fileName) => rm(join(targetDirectory, fileName), { force: true })));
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
  const currentReadOnly = isRecord(settings["files.readonlyInclude"])
    ? settings["files.readonlyInclude"]
    : {};
  const filesReadOnlyInclude = applyEditorLmReadOnlyProtection(currentReadOnly);
  const currentAssociations = isRecord(settings["workbench.editorAssociations"])
    ? settings["workbench.editorAssociations"]
    : {};
  const migratedAssociations = Object.fromEntries(Object.entries(currentAssociations).map(([pattern, editor]) => {
    const replacements: Record<string, string> = {
      "vscode.markdown.preview.editor": "editorlm-rtf-markdown-editor.editor",
      "rtf-markdown-editor.editor": "editorlm-rtf-markdown-editor.editor",
      "office-viewer.docx": "ooxmlViewer.docxEditor",
      "office-viewer.xlsx": "ooxmlViewer.xlsxEditor",
      "office-viewer.pptx": "ooxmlViewer.pptxEditor",
      "emailReader.msg": "editorlm-email-reader.msg",
      "emailReader.eml": "editorlm-email-reader.eml",
    };
    return [pattern, typeof editor === "string" ? replacements[editor] ?? editor : editor];
  }));
  const editorAssociations = {
    "*.msg": "editorlm-email-reader.msg",
    "*.eml": "editorlm-email-reader.eml",
    "*.md": "editorlm-rtf-markdown-editor.editor",
    "*.markdown": "editorlm-rtf-markdown-editor.editor",
    "*.pdf": "editorlm.pdfView",
    "*.html": "workbench.editor.browser",
    "*.htm": "workbench.editor.browser",
    "*.docx": "ooxmlViewer.docxEditor",
    "*.xlsx": "ooxmlViewer.xlsxEditor",
    "*.pptx": "ooxmlViewer.pptxEditor",
    ...migratedAssociations,
  };
  await mkdir(dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, `${JSON.stringify({
    ...settings,
    "files.exclude": filesExclude,
    "files.readonlyInclude": filesReadOnlyInclude,
    "workbench.editorAssociations": editorAssociations,
    "ooxmlViewer.useGoogleFonts": settings["ooxmlViewer.useGoogleFonts"] ?? false,
    "ooxmlViewer.mcpServer.enabled": settings["ooxmlViewer.mcpServer.enabled"] ?? "never",
  }, null, 2)}\n`, "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
