import { readClaudeGuidanceConfig, nativeSkillCommand, type ClaudeGuidanceConfig } from "../integrations/claudeGuidanceRegistration.js";
import { guidanceCodeModeHint } from "../shared/guidanceDelivery.js";
import { connectionNoticeFromRouter } from "./agentConnectionNotice.js";
import { agentHosts, agentHostIds, defaultAgentHost, distinctAssetHosts } from "../core/agentHosts.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

import type { ProjectLayoutVersion } from "../core/projectLayout.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { readProjectCapabilities, capabilityMapSection, medicalCapabilityId, type AgentHost } from "../capabilities/projectState.js";
import { syncUserSkillEnvelopes } from "./userSkills.js";
import { validateCoreSkillDeclaration } from "./coreSkillDeclaration.js";

import { readProjectSettings } from "../core/projectSettings.js";
import { workDocumentPaths } from "../core/workDocumentPaths.js";
import { refreshWorkDocumentRegister } from "./workDocuments.js";
import type { ProjectLanguage } from "../core/languages.js";

const assetRoot = path.join(__dirname, "..", "..", "..", "resources", "project-shell");
const managedToolAssets = [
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
  "ocr_review_evidence.py",
  "image_ocr.py",
  "azure_ocr.py",
  "azure_ocr_layout.py",
  "docx_source.py",
  "docx_page_view.py",
  "xlsx_source.py",
  "xlsx_inventory_contract.py",
  "extract-source.py",
  "convert-doc.py",
  "convert-msg.py",
  "msg-converter.cjs",
  "notebook_source.py",
  "pptx_source.py",
  "office_renderer.py",
  "visual_source_contract.py",
  "source_coverage.py",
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
  "office_word_ooxml.py",
  "office_pptx_xlsx_ooxml.py",
  "office_images.py",
  "office_slide_layout.py",
  "office-live.py",
  "office-live-com.ps1",
  "project_layout.py",
  "runtime_guard.py",
  "registry_state.py",
  "source_state.py",
] as const;

export async function refreshManagedProjectAssets(
  projectRoot: string,
  layoutVersion: ProjectLayoutVersion,
  options: { archiveLegacyRouter?: boolean; rollbackUninstalledCore?: boolean } = {},
): Promise<void> {
  const agentsTarget = path.join(projectRoot, "AGENTS.md");
  const capabilities = await readProjectCapabilities(projectRoot);
  if (options.archiveLegacyRouter) await archiveLegacyRouterOnce(projectRoot, agentsTarget);

  await fs.mkdir(path.join(projectRoot, ".editorlm"), { recursive: true });
  await replaceManagedSkillsWithEnvelopes(projectRoot, layoutVersion, options.rollbackUninstalledCore);
  await syncUserSkillEnvelopes(projectRoot, capabilities.hosts);
  const claudeGuidance = await readClaudeGuidanceConfig(projectRoot);
  const baseRouter = renderManagedAsset(await fs.readFile(path.join(assetRoot, "AGENTS.md"), "utf8"), layoutVersion);
  for (const host of distinctAssetHosts(agentHostIds, "routerFile")) {
    const data = agentHosts[host];
    const selected = capabilities.hosts.some(candidate => agentHosts[candidate].routerFile === data.routerFile);
    let router = selected ? baseRouter.replaceAll(agentHosts[defaultAgentHost].routerFile, data.routerFile).replaceAll(agentHosts[defaultAgentHost].skillsDir, data.skillsDir) : connectionNoticeFromRouter(baseRouter);
    if (selected && host === "claude-code" && claudeGuidance?.mode === "native") {
      router = renderClaudeWorkflowRouter(router);
    }
    await syncRouter(projectRoot, host, router, !selected);
  }
  await refreshManagedProjectMap(projectRoot, layoutVersion);
  await fs.rm(path.join(projectRoot, ".editorlm", "tools", "README.md"), { force: true });
}

export async function refreshManagedProjectMap(projectRoot: string, layoutVersion: ProjectLayoutVersion): Promise<void> {
  // Publish a complete map once. Readers must never see a missing or doubled
  // capabilities section, even when two windows open the project together.
  const target = path.join(projectRoot, ".editorlm", "PROJECT_MAP.md");
  const [template, settings, capabilities] = await Promise.all([
    fs.readFile(path.join(assetRoot, "PROJECT_MAP.md"), "utf8"),
    readProjectSettings(projectRoot), readProjectCapabilities(projectRoot),
  ]);
  const content = renderManagedAsset(template, layoutVersion, settings?.artifact) + capabilityMapSection(capabilities);
  if (await readTextIfPresent(target) !== content) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await atomicReplace(target, content);
  }
  await refreshWorkDocumentRegister(projectRoot, layoutVersion);
}

export async function refreshManagedTools(projectRoot: string): Promise<void> {
  const targetDirectory = path.join(projectRoot, ".editorlm", "tools");
  await fs.mkdir(targetDirectory, { recursive: true });
  // Retire only the known shipped implementation; preserve edits and links.
  const retiredTools: Record<string, string[]> = {
    "extract-html.py": ["fef4f19065b347fbe61822736bec1dfdc90fa4e569adf2b7471becb3c35075ff",
      "3e51d0ac4f2418fafaf3ef983d3a14e759ca8af05e9daf3796afab38c891f7fa",
      "8d2e43bf7f3aee71ba5caebfd23717861b32c5b2e3ec86f47897ee07817aac94"],
    "build_hebrew_docx.py": ["19624e74a9ddf1b5918da98f66a208faa99a60fb2776d9bfcd870bb3220ace5c"],
  };
  for (const [name, hashes] of Object.entries(retiredTools)) {
    const retired = path.join(targetDirectory, name);
    const old = await fs.lstat(retired).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (old?.isFile() && !old.isSymbolicLink()
      && await fs.realpath(targetDirectory) === path.join(await fs.realpath(projectRoot), ".editorlm", "tools")) {
      const content = (await fs.readFile(retired, "utf8")).replace(/\r\n/g, "\n");
      // Explicit implementations from Git history; never infer ownership from a name.
      if (hashes.includes(sha256(content))) await fs.unlink(retired);
    }
  }
  await Promise.all(managedToolAssets.map((fileName) =>
    copyManagedAssetIfChanged(path.join(assetRoot, "tools", fileName), path.join(targetDirectory, fileName)),
  ));
}

interface ManagedSkillEnvelopeRecord { name: string; path: string; sha256: string; host?: AgentHost; packageId?: string; releaseVersion?: string }
interface ManagedSkillEnvelopeManifest { schemaVersion: 1 | 2; envelopeFormatVersion: string; skills: ManagedSkillEnvelopeRecord[] }

async function replaceManagedSkillsWithEnvelopes(projectRoot: string, layoutVersion: ProjectLayoutVersion, rollbackUninstalledCore = false): Promise<void> {
  const sourceRoot = path.join(assetRoot, "skills", "stubs");
  const claudeGuidance = await readClaudeGuidanceConfig(projectRoot);
  const manifestPath = path.join(projectRoot, ".editorlm", "state", "managed-skill-stubs.json");
  const previous = await readManagedSkillManifest(manifestPath);
  const capabilities = await readProjectCapabilities(projectRoot);
  const allSourceEntries = (await fs.readdir(sourceRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("medical-"))
    .sort((left, right) => left.name.localeCompare(right.name));
  const declaredCore = new Set((capabilities.enabled["editorlm.core"]?.skills ?? []).map(skill => skill.name));
  // Only transaction rollback can intentionally restore a baseline without core.
  // Normal refresh must still reject missing capability state. Retirement below
  // removes only hash-matching managed envelopes and preserves user edits.
  if (!declaredCore.size && previous?.skills.some(skill => skill.packageId === "editorlm.core") && !rollbackUninstalledCore) throw new Error("capability_state_repair_required");
  if (declaredCore.size) await validateCoreSkillDeclaration([...declaredCore]);
  const sourceEntries = allSourceEntries.filter(entry => declaredCore.has(`editorlm-${entry.name}`));
  const next: Array<ManagedSkillEnvelopeRecord & { content: string; absolutePath: string }> = [];

  for (const host of distinctAssetHosts(capabilities.hosts, "skillsDir")) for (const entry of sourceEntries) {
    const name = `editorlm-${entry.name}`;
    const content = skillEnvelope(renderManagedAsset(await fs.readFile(path.join(sourceRoot, entry.name, "SKILL.md"), "utf8"), layoutVersion), host, name, claudeGuidance);
    const relativePath = `${agentHosts[host].skillsDir}/${name}/SKILL.md`;
    const absolutePath = path.join(projectRoot, ...relativePath.split("/"));
    const packageId = entry.name.startsWith("medical-") ? medicalCapabilityId : "editorlm.core";
    next.push({ name, host, packageId, releaseVersion: capabilities.enabled[packageId]?.version ?? "1.0.0", path: relativePath, sha256: sha256(content), content, absolutePath });
  }

  for (const host of distinctAssetHosts(capabilities.hosts, "skillsDir")) for (const [packageId, release] of Object.entries(capabilities.enabled)) {
    for (const skill of release.skills ?? []) {
      const relativePath = `${agentHosts[host].skillsDir}/${skill.name}/SKILL.md`;
      const bundled = next.find(item => item.path === relativePath);
      // Core metadata also lists the shipped native envelopes. Keep their full
      // activation body rather than registering the same skill a second time.
      if (bundled && packageId === "editorlm.core" && bundled.packageId === packageId) continue;
      if (bundled) throw new Error("capability_skill_collision");
      const content = skillEnvelope(`---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n# EditorLM managed skill\n\nFirst call the EditorLM MCP tool \`get_skill\` with \`name: "${skill.name}"\` and load the complete authenticated instructions before working.\n`, host, skill.name, claudeGuidance);
      next.push({ name: skill.name, host, packageId, releaseVersion: release.version, path: relativePath, sha256: sha256(content), content, absolutePath: path.join(projectRoot, ...relativePath.split("/")) });
    }
  }

  const unchanged = new Set<string>();
  for (const item of next) {
    const current = await readTextIfPresent(item.absolutePath);
    if (current === item.content) { unchanged.add(item.path); continue; }
    if (current === undefined) continue;
    const owned = previous?.skills.find((skill) => skill.path === item.path);
    if (!owned || sha256(current) !== owned.sha256) {
      throw new Error(`EditorLM skill-envelope collision at ${item.path}; preserve or move the existing user-owned skill before retrying.`);
    }
  }

  for (const item of next) {
    if (unchanged.has(item.path)) continue;
    await fs.mkdir(path.dirname(item.absolutePath), { recursive: true });
    await atomicReplace(item.absolutePath, item.content);
  }

  const nextPaths = new Set(next.map((item) => item.path));
  for (const retired of previous?.skills ?? []) {
    if (nextPaths.has(retired.path) || !isManagedEnvelopePath(retired.path)) continue;
    const absolutePath = path.join(projectRoot, ...retired.path.split("/"));
    const current = await readTextIfPresent(absolutePath);
    if (current === undefined || sha256(current) !== retired.sha256) continue;
    await fs.rm(absolutePath, { force: true }); // Never remove user additions beside a managed SKILL.md.
  }

  for (const hostRoot of agentHostIds.map(host => path.join(projectRoot, agentHosts[host].skillsDir))) {
    for (const entry of await fs.readdir(hostRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !/^editorlm-[a-z0-9-]+$/.test(entry.name)) continue;
      const relativePath = path.relative(projectRoot, path.join(hostRoot, entry.name, "SKILL.md")).replaceAll("\\", "/");
      if (nextPaths.has(relativePath)) continue;
      const owned = previous?.skills.find(skill => skill.path === relativePath);
      const current = await readTextIfPresent(path.join(projectRoot, ...relativePath.split("/")));
      if (current !== undefined && !owned) throw new Error("managed_skill_manifest_missing");
    }
  }

  const manifest: ManagedSkillEnvelopeManifest = {
    schemaVersion: 2,
    envelopeFormatVersion: "4",
    skills: next.map(({ name, path: relativePath, sha256: digest, host, packageId, releaseVersion }) => ({ name, path: relativePath, sha256: digest, host, packageId, releaseVersion })),
  };
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  if (await readTextIfPresent(manifestPath) !== serialized) await atomicReplace(manifestPath, serialized);
  await fs.rm(path.join(projectRoot, ".editorlm", "skills", "defaults"), { recursive: true, force: true });
}

async function syncRouter(projectRoot: string, host: AgentHost, content?: string, noticeOnly = false): Promise<void> {
  const { routerKind: kind, routerFile } = agentHosts[host];
  const target = path.join(projectRoot, routerFile);
  const receipt = path.join(projectRoot, ".editorlm", "state", `${kind}-router.sha256`);
  const current = await readTextIfPresent(target), owned = await readTextIfPresent(receipt);
  if (content !== undefined) {
    if (current !== undefined && sha256(current) !== owned && current !== content) {
      if (noticeOnly) return; // Foreign/user-edited routers are preserved; the notice is best effort.
      throw new Error(`${kind}_router_collision`);
    }
    if (current !== content) await atomicReplace(target, content);
    const digest = sha256(content);
    if (owned !== digest) await atomicReplace(receipt, digest);
    return;
  }
  if (owned === undefined) return;
  if (current !== undefined && sha256(current) !== owned) throw new Error(`${kind}_router_collision`);
  if (current !== undefined) await fs.rm(target, { force: true });
  await fs.rm(receipt, { force: true });
}

async function readManagedSkillManifest(manifestPath: string): Promise<ManagedSkillEnvelopeManifest | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(manifestPath, "utf8")) as ManagedSkillEnvelopeManifest;
    if (![1, 2].includes(value.schemaVersion) || !Array.isArray(value.skills)) throw new Error("managed_skill_manifest_schema_unsupported");
    return value;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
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
  return agentHostIds.some(host => {
    const prefix = `${agentHosts[host].skillsDir}/`;
    return relativePath.startsWith(prefix) && /^editorlm-[a-z0-9-]+\/SKILL\.md$/.test(relativePath.slice(prefix.length));
  });
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Compare actual bytes, not timestamps. A synchronized folder can preserve
 * the timestamp of a different revision or hold a current file open for read. */
export async function copyManagedAssetIfChanged(source: string, target: string): Promise<void> {
  const content = await fs.readFile(source);
  try {
    const info = await fs.lstat(target);
    if (!info.isFile()) throw new Error("managed_asset_not_file");
    if (info.size === content.length && content.equals(await fs.readFile(target))) return;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  await atomicReplace(target, content);
}

export function renderManagedAsset(content: string, layoutVersion: ProjectLayoutVersion, artifact: ProjectLanguage = "English"): string {
  const work = workDocumentPaths(artifact);
  content = content.replaceAll("{{MEDICAL_EVIDENCE_INDEX}}", work.medicalEvidence)
    .replaceAll("{{MEDICAL_SUMMARY_PATH}}", work.medicalSummary);
  const layout = layoutVersion === 2
    ? {
        PLAN_PATH: work.plan,
        PLAN_LINK: encodeURI(`../${work.plan}`),
        VERIFICATION_PATH: work.verification,
        VERIFICATION_LINK: encodeURI(`../${work.verification}`),
        EVIDENCE_GAPS_LINK: encodeURI(`../${work.evidenceGaps}`),
        UNREADABLE_PAGES_LINK: encodeURI(`../${work.unreadablePages}`),
        EDITABLE_OUTPUT_FOLDER: "work",
        FINAL_OUTPUT_FOLDER: "work",
        STARTER_LINK: "../sources/starter/",
        EXAMPLES_LINK: "../sources/examples/",
        USER_TEMPLATES_LINK: "../sources/templates/",
        WORK_LINK: "../work/",
      }
    : {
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
        PRIVATE_PYTHON_COMMAND: process.env.EDITORLM_DESKTOP_SESSION_FILE ? '"$EDITORLM_DESKTOP_PYTHON"' : '"$HOME/Library/Application Support/EditorLM/runtime/python-3.12.10/bin/python3"',
        PRIVATE_PYTHON_CODE_FENCE: "bash",
      }
    : process.platform === "linux" ? {
        PRIVATE_PYTHON_COMMAND: '"${XDG_DATA_HOME:-$HOME/.local/share}/EditorLM/runtime/python-3.12.10/bin/python3"',
        PRIVATE_PYTHON_CODE_FENCE: "bash",
      } : {
        PRIVATE_PYTHON_COMMAND: process.env.EDITORLM_DESKTOP_SESSION_FILE ? '& "$env:EDITORLM_DESKTOP_PYTHON"' : '& "$env:LOCALAPPDATA\\EditorLM\\runtime\\python-3.12.10\\Scripts\\python.exe"',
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

function skillEnvelope(content: string, host: AgentHost, name: string, config?: Pick<ClaudeGuidanceConfig, "mode">): string {
  if (host !== "claude-code") return content + "\n" + guidanceCodeModeHint.trim() + "\n";
  if (config?.mode !== "native") return content;
  const header = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  if (!header) throw Error("managed_skill_frontmatter_missing");
  const command = nativeSkillCommand(config, name);
  const nativeHeader = header[0].replace(/---\r?\n$/, `allowed-tools: ${JSON.stringify([`Bash(${command})`])}\n---\n`);
  return nativeHeader + "\n!`" + command + "`\n";
}

export function renderClaudeWorkflowRouter(router: string): string {
  const workflowStartup = "2. Call the MCP tool `get_project_workflow` to load the complete cloud-managed project workflow.";
  if (router.split(workflowStartup).length !== 2) throw Error("claude_workflow_router_template_changed");
  return router.replace(workflowStartup, "2. Use the complete EditorLM workflow delivered by the current SessionStart hook. Do not call get_project_workflow again when that body is present. If it is missing or the hook failed, explicitly call get_project_workflow before work; report access failures accurately.\n3. Activate EditorLM skills through Claude's native Skill tool so their complete bodies are loaded by the managed envelopes. Do not bypass native activation with get_skill. If activation fails, report the failure; do not silently switch delivery paths.");
}
