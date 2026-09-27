import { createHash } from "node:crypto";
import { installPortableGuidanceLaunchers, portableGuidanceInvocation, writeLocalGuidanceBinding, removeLocalGuidanceBinding, type LauncherHashes } from "./claudePortableLauncher.js";
import * as fs from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { atomicReplace } from "../shared/atomicReplace.js";

export interface ClaudeGuidanceConfig { mode: "native" | "mcp"; node: string; loader: string; registry: string; project: string }
interface Receipt { schemaVersion: 1; hook?: unknown; config?: Pick<ClaudeGuidanceConfig, "mode">; previousHook?: unknown; launcherHashes?: LauncherHashes }
const statePath = (project: string) => join(project, ".editorlm", "state", "claude-guidance.json");
async function readOptional(file: string): Promise<string | undefined> {
  try { const stat = await fs.lstat(file); if (!stat.isFile() || stat.isSymbolicLink()) throw Error("claude_guidance_unsafe_file"); return await fs.readFile(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export async function readClaudeGuidanceConfig(project: string): Promise<Pick<ClaudeGuidanceConfig, "mode"> | undefined> {
  const text = await readOptional(statePath(project));
  if (!text) return undefined;
  const receipt = JSON.parse(text) as Receipt;
  if (receipt.schemaVersion !== 1) throw Error("claude_guidance_receipt_invalid");
  return receipt.config;
}
export function guidanceArguments(config: ClaudeGuidanceConfig): string[] {
  return [config.loader, "--bridge-registry", config.registry, "--project-root", config.project];
}
/** Shell form is needed only for Claude skill dynamic injection, not hooks. */
export function nativeSkillCommand(config: Pick<ClaudeGuidanceConfig, "mode">, name: string): string {
  if (!/^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw Error("invalid_skill_identity");
  const quote = (value: string): string => {
    if (/[\r\n`]/.test(value)) throw Error("claude_guidance_unsafe_path");
    return "'" + value.replaceAll("\\", "/").replaceAll("'", "'\"'\"'") + "'";
  };
  const invocation = portableGuidanceInvocation("skill", name);
  return [invocation.command, ...invocation.args].map(quote).join(" ");
}

/** Own only the exact hook entry. Preserve all other settings and hooks. */
export async function registerClaudeGuidance(project: string, config?: ClaudeGuidanceConfig, localRoot?: string): Promise<boolean> {
  if (!isAbsolute(project)) throw Error("claude_guidance_unsafe_path");
  if (!config && !await readOptional(statePath(project))) { await removeLocalGuidanceBinding(project, localRoot); return false; }
  if (config && (config.project !== project || !["native", "mcp"].includes(config.mode) || ![config.node, config.loader, config.registry].every(isAbsolute))) throw Error("claude_guidance_config_invalid");
  const state = join(project, ".editorlm", "state"), claude = join(project, ".claude");
  for (const dir of [project, join(project, ".editorlm"), state, claude]) {
    await fs.mkdir(dir, { recursive: true });
    const stat = await fs.lstat(dir); if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("claude_guidance_unsafe_path");
  }
  const lock = await acquireOwnedFileLock(join(state, "claude-guidance.lock"), "claude-guidance-registration");
  try {
    const receiptText = await readOptional(statePath(project));
    const receipt: Receipt = receiptText ? JSON.parse(receiptText) : { schemaVersion: 1 };
    if (receipt.schemaVersion !== 1) throw Error("claude_guidance_receipt_invalid");
    const file = join(claude, "settings.json"), before = await readOptional(file);
    const settings = before ? JSON.parse(before) : {};
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw Error("claude_guidance_settings_invalid");
    if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== "object" || Array.isArray(settings.hooks))) throw Error("claude_guidance_settings_invalid");
    const entries: unknown[] = settings.hooks?.SessionStart ?? [];
    if (!Array.isArray(entries)) throw Error("claude_guidance_settings_invalid");
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const retained = entries.filter(entry => !(receipt.hook && same(entry, receipt.hook)) && !(receipt.previousHook && same(entry, receipt.previousHook)));
    if (receipt.hook && retained.length === entries.length && entries.some(entry => JSON.stringify(entry).match(/claudeGuidance\.js|claude-guidance\.(?:ps1|sh)/))) throw Error("claude_guidance_hook_modified");
    const localChanged = config ? await writeLocalGuidanceBinding(config, localRoot) : (await removeLocalGuidanceBinding(project, localRoot), false);
    const launcherHashes = receipt.launcherHashes ?? {};
    const launchersChanged = config ? await installPortableGuidanceLaunchers(project, launcherHashes, async hashes => {
      await atomicReplace(statePath(project), JSON.stringify({ ...receipt, launcherHashes: hashes }));
    }) : false;
    const hook = config?.mode === "native" ? { matcher: "startup|resume|clear|compact", hooks: [{ type: "command", ...portableGuidanceInvocation("workflow"), timeout: 30, statusMessage: "Loading EditorLM guidance" }] } : undefined;
    if (hook && !retained.some(entry => same(entry, hook))) retained.push(hook);
    if (retained.length || settings.hooks?.SessionStart) settings.hooks = { ...settings.hooks, SessionStart: retained };
    const after = JSON.stringify(settings, null, 2) + "\n";
    const receiptAfter = JSON.stringify({ schemaVersion: 1, launcherHashes, ...(hook ? { hook } : {}), ...(config ? { config: { mode: config.mode } } : {}) });
    if (after === before && receiptAfter === receiptText) return localChanged || launchersChanged;
    if (await readOptional(file) !== before) throw Error("claude_guidance_concurrent_edit");
    // Receipt first allows safe retry after an interrupted settings write; exact matching is idempotent.
    await atomicReplace(statePath(project), JSON.stringify({ ...JSON.parse(receiptAfter), previousHook: receipt.previousHook ?? receipt.hook }));
    if (after !== before && (before !== undefined || hook)) await atomicReplace(file, after);
    await atomicReplace(statePath(project), receiptAfter);
    return true;
  } finally { await lock.release(); }
}

/** Remove only unchanged Claude envelopes proved by the managed manifest. */
export async function removeOwnedClaudeEnvelopes(project: string): Promise<void> {
  const file = join(project, ".editorlm", "state", "managed-skill-stubs.json");
  const text = await readOptional(file); if (!text) return;
  const manifest = JSON.parse(text);
  if (![1, 2].includes(manifest.schemaVersion) || !Array.isArray(manifest.skills)) throw Error("managed_skill_manifest_schema_unsupported");
  const retained = [];
  for (const item of manifest.skills) {
    if (!/^\.claude\/skills\/editorlm-[a-z0-9-]+\/SKILL\.md$/.test(item.path ?? "")) { retained.push(item); continue; }
    const target = join(project, ...item.path.split("/")), current = await readOptional(target);
    if (current !== undefined && createHash("sha256").update(current).digest("hex") !== item.sha256) { retained.push(item); continue; }
    await fs.rm(target, { force: true });
  }
  if (retained.length !== manifest.skills.length) await atomicReplace(file, JSON.stringify({ ...manifest, skills: retained }, null, 2) + "\n");
}
