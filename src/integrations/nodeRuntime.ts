import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function findSqliteCapableNodeRuntime(): Promise<string> {
  const candidates: string[] = [];
  const codexRuntimeRoot = path.join(process.env.LOCALAPPDATA ?? "", "OpenAI", "Codex", "runtimes", "cua_node");
  try {
    const versions = (await fs.readdir(codexRuntimeRoot)).sort().reverse();
    for (const version of versions) {
      candidates.push(path.join(codexRuntimeRoot, version, "bin", "node.exe"));
    }
  } catch {
    // The system Node command below remains a cross-platform fallback.
  }
  candidates.push("node");

  for (const candidate of candidates) {
    if (candidate !== "node" && !await fs.access(candidate).then(() => true, () => false)) continue;
    if (await nodeRuntimeSupportsSqlite(candidate)) return candidate;
  }
  throw new Error("EditorLM tools require a Node.js runtime with node:sqlite support. Update Codex or install Node.js 22.5 or later, then try again.");
}

export async function nodeRuntimeSupportsSqlite(command: string): Promise<boolean> {
  try {
    await execFileAsync(command, ["-e", "require('node:sqlite')"], { windowsHide: true, timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}
