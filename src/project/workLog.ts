import { appendFile } from "node:fs/promises";
import { join } from "node:path";

export type WorkLogFileChange = "created" | "updated";

/**
 * The fallback is intentionally limited to artifacts Codex is likely to create
 * or revise. Source uploads and internal state changes are tracked elsewhere.
 */
export function isWorkLoggablePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  if (!normalized || normalized === ".editorlm/WORK_LOG.md") return false;
  if (normalized.startsWith("sources/") || normalized.startsWith(".git/") || normalized.startsWith(".vscode/")) return false;
  if (normalized.startsWith("node_modules/") || normalized.startsWith(".editorlm/state/")) return false;
  if (normalized === ".editorlm/source-registry.json" || normalized === ".editorlm/processing-log.jsonl") return false;
  return true;
}

export async function appendAutomaticFileChange(
  rootPath: string,
  relativePath: string,
  change: WorkLogFileChange,
): Promise<void> {
  if (!isWorkLoggablePath(relativePath)) return;

  const timestamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const verb = change === "created" ? "Created" : "Updated";
  const entry = `\n### ${timestamp} UTC — File ${change}\n\n- Done: ${verb} \`${relativePath.replace(/\\/g, "/")}\`.\n- Decisions/approvals: Recorded automatically by EditorLM.\n- Exceptions or open gaps: Add a Codex summary if this change needs explanation.\n- Next: Review or continue the related work.\n`;
  await appendFile(join(rootPath, ".editorlm", "WORK_LOG.md"), entry, "utf8");
}
