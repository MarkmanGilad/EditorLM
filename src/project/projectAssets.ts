import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { ProjectLayoutVersion } from "../core/projectLayout.js";

const assetRoot = path.join(__dirname, "..", "..", "..", "resources", "project-shell");
const managedToolAssets = [
  "extract-html.py",
  "extract-source.py",
  "ocr-source.py",
  "build-evidence-pdf.py",
  "finalize-document.py",
  "build_hebrew_docx.py",
  "finalize-word.py",
  "project_layout.py",
] as const;

export async function refreshManagedProjectAssets(
  projectRoot: string,
  layoutVersion: ProjectLayoutVersion,
  options: { archiveLegacyRouter?: boolean } = {},
): Promise<void> {
  const agentsTarget = path.join(projectRoot, "AGENTS.md");
  if (options.archiveLegacyRouter) await archiveLegacyRouterOnce(projectRoot, agentsTarget);

  await fs.mkdir(path.join(projectRoot, ".editorlm"), { recursive: true });
  await Promise.all([
    copyRenderedAsset(path.join(assetRoot, "AGENTS.md"), agentsTarget, layoutVersion),
    copyRenderedAsset(path.join(assetRoot, "PROJECT_MAP.md"), path.join(projectRoot, ".editorlm", "PROJECT_MAP.md"), layoutVersion),
    copyRenderedAsset(path.join(assetRoot, "tools", "README.md"), path.join(projectRoot, ".editorlm", "tools", "README.md"), layoutVersion),
    replaceManagedSkills(projectRoot, layoutVersion),
  ]);
}

export async function refreshManagedProjectMap(projectRoot: string, layoutVersion: ProjectLayoutVersion): Promise<void> {
  await copyRenderedAsset(
    path.join(assetRoot, "PROJECT_MAP.md"),
    path.join(projectRoot, ".editorlm", "PROJECT_MAP.md"),
    layoutVersion,
  );
}

export async function refreshManagedTools(projectRoot: string): Promise<void> {
  const targetDirectory = path.join(projectRoot, ".editorlm", "tools");
  await fs.mkdir(targetDirectory, { recursive: true });
  await Promise.all(managedToolAssets.map((fileName) =>
    fs.copyFile(path.join(assetRoot, "tools", fileName), path.join(targetDirectory, fileName)),
  ));
}

async function replaceManagedSkills(projectRoot: string, layoutVersion: ProjectLayoutVersion): Promise<void> {
  const source = path.join(assetRoot, "skills", "defaults");
  const target = path.join(projectRoot, ".editorlm", "skills", "defaults");
  await fs.rm(target, { recursive: true, force: true });
  await copyRenderedTree(source, target, layoutVersion);
}

async function copyRenderedTree(source: string, target: string, layoutVersion: ProjectLayoutVersion): Promise<void> {
  await fs.mkdir(target, { recursive: true });
  const entries = await fs.readdir(source, { withFileTypes: true });
  await Promise.all(entries.map(async (entry) => {
    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);
    if (entry.isDirectory()) await copyRenderedTree(sourcePath, targetPath, layoutVersion);
    else if (entry.isFile()) await copyRenderedAsset(sourcePath, targetPath, layoutVersion);
  }));
}

async function copyRenderedAsset(source: string, target: string, layoutVersion: ProjectLayoutVersion): Promise<void> {
  const rendered = renderManagedAsset(await fs.readFile(source, "utf8"), layoutVersion);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, rendered, "utf8");
}

export function renderManagedAsset(content: string, layoutVersion: ProjectLayoutVersion): string {
  const layout = layoutVersion === 2
    ? {
        PROJECT_SUBJECT_PATH: "work/PROJECT_SUBJECT.md",
        PROJECT_SUBJECT_LINK: "../work/PROJECT_SUBJECT.md",
        PLAN_PATH: "work/PLAN.md",
        PLAN_LINK: "../work/PLAN.md",
        VERIFICATION_PATH: "work/VERIFICATION.md",
        VERIFICATION_LINK: "../work/VERIFICATION.md",
        EVIDENCE_GAPS_LINK: "../work/EVIDENCE_GAPS.md",
        UNREADABLE_PAGES_LINK: "../work/UNREADABLE_PAGES.md",
        EDITABLE_OUTPUT_FOLDER: "work",
        FINAL_OUTPUT_FOLDER: "work",
        STARTER_LINK: "../sources/starter/",
        EXAMPLES_LINK: "../sources/examples/",
        USER_TEMPLATES_LINK: "../sources/templates/",
        WORK_LINK: "../work/",
      }
    : {
        PROJECT_SUBJECT_PATH: "PROJECT_SUBJECT.md",
        PROJECT_SUBJECT_LINK: "../PROJECT_SUBJECT.md",
        PLAN_PATH: "PLAN.md",
        PLAN_LINK: "../PLAN.md",
        VERIFICATION_PATH: "VERIFICATION.md",
        VERIFICATION_LINK: "../VERIFICATION.md",
        EVIDENCE_GAPS_LINK: "../EVIDENCE_GAPS.md",
        UNREADABLE_PAGES_LINK: "../UNREADABLE_PAGES.md",
        EDITABLE_OUTPUT_FOLDER: "draft",
        FINAL_OUTPUT_FOLDER: "deliverables",
        STARTER_LINK: "../base/",
        EXAMPLES_LINK: "../examples/",
        USER_TEMPLATES_LINK: "../templates/",
        WORK_LINK: "../draft/",
      };
  const platform = process.platform === "darwin"
    ? {
        PRIVATE_PYTHON_COMMAND: '"$HOME/Library/Application Support/EditorLM/runtime/python-3.12.10/bin/python3"',
        PRIVATE_PYTHON_CODE_FENCE: "bash",
      }
    : {
        PRIVATE_PYTHON_COMMAND: '& "$env:LOCALAPPDATA\\EditorLM\\runtime\\python-3.12.10\\Scripts\\python.exe"',
        PRIVATE_PYTHON_CODE_FENCE: "powershell",
      };
  const values: Record<string, string> = { ...layout, ...platform };
  const rendered = content.replace(/\{\{([A-Z0-9_]+)\}\}/g, (placeholder, name: string) => values[name] ?? placeholder);
  const unresolved = rendered.match(/\{\{[A-Z0-9_]+\}\}/g);
  if (unresolved) throw new Error(`Unresolved EditorLM project-shell placeholder: ${unresolved[0]}`);
  return rendered;
}

async function archiveLegacyRouterOnce(projectRoot: string, agentsPath: string): Promise<void> {
  let existing: string;
  try {
    existing = await fs.readFile(agentsPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) return;
    throw error;
  }
  const packagedRouter = await fs.readFile(path.join(assetRoot, "AGENTS.md"), "utf8");
  if (existing === packagedRouter) return;
  const archive = path.join(projectRoot, ".editorlm", "migrations", "AGENTS.legacy.md");
  await fs.mkdir(path.dirname(archive), { recursive: true });
  try {
    await fs.writeFile(archive, existing, { encoding: "utf8", flag: "wx" });
  } catch (error: unknown) {
    if (!isAlreadyExists(error)) throw error;
  }
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

function isAlreadyExists(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "EEXIST";
}
