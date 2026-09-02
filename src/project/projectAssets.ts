import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

import type { ProjectLayoutVersion } from "../core/projectLayout.js";
import { atomicWrite } from "../shared/atomicWrite.js";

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
  await replaceManagedSkillsWithEnvelopes(projectRoot, layoutVersion);
  await Promise.all([
    copyRenderedAsset(path.join(assetRoot, "AGENTS.md"), agentsTarget, layoutVersion),
    copyRenderedAsset(path.join(assetRoot, "PROJECT_MAP.md"), path.join(projectRoot, ".editorlm", "PROJECT_MAP.md"), layoutVersion),
    copyRenderedAsset(path.join(assetRoot, "tools", "README.md"), path.join(projectRoot, ".editorlm", "tools", "README.md"), layoutVersion),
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

interface ManagedSkillEnvelopeRecord { name: string; path: string; sha256: string }
interface ManagedSkillEnvelopeManifest { schemaVersion: 1; catalogVersion: string; skills: ManagedSkillEnvelopeRecord[] }

async function replaceManagedSkillsWithEnvelopes(projectRoot: string, layoutVersion: ProjectLayoutVersion): Promise<void> {
  const sourceRoot = path.join(assetRoot, "skills", "stubs");
  const targetRoot = path.join(projectRoot, ".agents", "skills");
  const manifestPath = path.join(projectRoot, ".editorlm", "state", "managed-skill-stubs.json");
  const previous = await readManagedSkillManifest(manifestPath);
  const sourceEntries = (await fs.readdir(sourceRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name));
  const next: Array<ManagedSkillEnvelopeRecord & { content: string; absolutePath: string }> = [];

  for (const entry of sourceEntries) {
    const content = renderManagedAsset(await fs.readFile(path.join(sourceRoot, entry.name, "SKILL.md"), "utf8"), layoutVersion);
    const name = `editorlm-${entry.name}`;
    const relativePath = `.agents/skills/${name}/SKILL.md`;
    const absolutePath = path.join(targetRoot, name, "SKILL.md");
    next.push({ name, path: relativePath, sha256: sha256(content), content, absolutePath });
  }

  for (const item of next) {
    const current = await readTextIfPresent(item.absolutePath);
    if (current === undefined || current === item.content) continue;
    const owned = previous?.skills.find((skill) => skill.path === item.path);
    if (!owned || sha256(current) !== owned.sha256) {
      throw new Error(`EditorLM skill-envelope collision at ${item.path}; preserve or move the existing user-owned skill before retrying.`);
    }
  }

  for (const item of next) {
    await fs.mkdir(path.dirname(item.absolutePath), { recursive: true });
    await atomicWrite(item.absolutePath, item.content);
  }

  const nextPaths = new Set(next.map((item) => item.path));
  for (const retired of previous?.skills ?? []) {
    if (nextPaths.has(retired.path) || !isManagedEnvelopePath(retired.path)) continue;
    const absolutePath = path.join(projectRoot, ...retired.path.split("/"));
    const current = await readTextIfPresent(absolutePath);
    if (current === undefined || sha256(current) !== retired.sha256) continue;
    await fs.rm(path.dirname(absolutePath), { recursive: true, force: true });
  }

  const manifest: ManagedSkillEnvelopeManifest = {
    schemaVersion: 1,
    catalogVersion: "1",
    skills: next.map(({ name, path: relativePath, sha256: digest }) => ({ name, path: relativePath, sha256: digest })),
  };
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await atomicWrite(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await fs.rm(path.join(projectRoot, ".editorlm", "skills", "defaults"), { recursive: true, force: true });
}

async function readManagedSkillManifest(manifestPath: string): Promise<ManagedSkillEnvelopeManifest | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(manifestPath, "utf8")) as ManagedSkillEnvelopeManifest;
    return value.schemaVersion === 1 && Array.isArray(value.skills) ? value : undefined;
  } catch {
    return undefined;
  }
}

async function readTextIfPresent(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

function isManagedEnvelopePath(relativePath: string): boolean {
  return /^\.agents\/skills\/editorlm-[a-z0-9-]+\/SKILL\.md$/.test(relativePath);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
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
