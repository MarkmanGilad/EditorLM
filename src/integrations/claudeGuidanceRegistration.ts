import * as fs from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { atomicReplace } from "../shared/atomicReplace.js";

export interface ClaudeGuidanceConfig { mode: "native" | "mcp"; node: string; loader: string; registry: string; project: string }
interface Receipt { schemaVersion: 1; hook?: unknown; config?: ClaudeGuidanceConfig; previousHook?: unknown }
const statePath = (project: string) => join(project, ".editorlm", "state", "claude-guidance.json");
async function readOptional(file: string): Promise<string | undefined> {
  try { const stat = await fs.lstat(file); if (!stat.isFile() || stat.isSymbolicLink()) throw Error("claude_guidance_unsafe_file"); return await fs.readFile(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export async function readClaudeGuidanceConfig(project: string): Promise<ClaudeGuidanceConfig | undefined> {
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
export function nativeSkillCommand(config: ClaudeGuidanceConfig, name: string): string {
  if (!/^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw Error("invalid_skill_identity");
  const quote = (value: string): string => {
    if (/[\r\n`]/.test(value)) throw Error("claude_guidance_unsafe_path");
    return "'" + value.replaceAll("\\", "/").replaceAll("'", "'\"'\"'") + "'";
  };
  return [config.node, ...guidanceArguments(config), "--skill", name].map(quote).join(" ");
}

/** Own only the exact hook entry. Preserve all other settings and hooks. */
export async function registerClaudeGuidance(project: string, config?: ClaudeGuidanceConfig): Promise<boolean> {
  if (!isAbsolute(project)) throw Error("claude_guidance_unsafe_path");
  if (!config && !await readOptional(statePath(project))) return false;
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
    if (receipt.hook && retained.length === entries.length && entries.some(entry => JSON.stringify(entry).includes("claudeGuidance.js"))) throw Error("claude_guidance_hook_modified");
    const hook = config?.mode === "native" ? { matcher: "startup|resume|clear|compact", hooks: [{ type: "command", command: config.node, args: [...guidanceArguments(config), "--workflow"], timeout: 30, statusMessage: "Loading EditorLM guidance" }] } : undefined;
    if (hook && !retained.some(entry => same(entry, hook))) retained.push(hook);
    if (retained.length || settings.hooks?.SessionStart) settings.hooks = { ...settings.hooks, SessionStart: retained };
    const after = JSON.stringify(settings, null, 2) + "\n";
    const receiptAfter = JSON.stringify({ schemaVersion: 1, ...(hook ? { hook } : {}), ...(config ? { config } : {}) });
    if (after === before && receiptAfter === receiptText) return false;
    if (await readOptional(file) !== before) throw Error("claude_guidance_concurrent_edit");
    // Receipt first allows safe retry after an interrupted settings write; exact matching is idempotent.
    await atomicReplace(statePath(project), JSON.stringify({ ...JSON.parse(receiptAfter), previousHook: receipt.previousHook ?? receipt.hook }));
    if (after !== before && (before !== undefined || hook)) await atomicReplace(file, after);
    await atomicReplace(statePath(project), receiptAfter);
    return true;
  } finally { await lock.release(); }
}
