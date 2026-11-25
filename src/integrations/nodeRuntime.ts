import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { editorLmApplicationDataRoot } from "../core/usageConsent.js";

const execFileAsync = promisify(execFile);

export async function findSqliteCapableNodeRuntime(options: { includeCodexRuntime?: boolean } = {}): Promise<string> {
  const candidates: string[] = [];
  const privateRoot = process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_RUNTIME
    ? path.join(process.env.EDITORLM_DESKTOP_RUNTIME, "node") : path.join(editorLmApplicationDataRoot(), "EditorLM", "runtime", "node");
  const privateNode = path.join(privateRoot, process.platform === "win32" ? "node.exe" : "node");
  try {
    const receipt = JSON.parse(await fs.readFile(path.join(privateRoot, "node-receipt.json"), "utf8"));
    const bytes = await fs.readFile(privateNode);
    if (receipt.schemaVersion !== 1 || createHash("sha256").update(bytes).digest("hex") !== receipt.executableSha256) throw new Error("node_runtime_integrity_invalid");
    candidates.push(privateNode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const codexRuntimeRoot of options.includeCodexRuntime === false ? [] : codexNodeRuntimeRoots()) {
    try {
      const versions = (await fs.readdir(codexRuntimeRoot)).sort().reverse();
      for (const version of versions) {
        candidates.push(path.join(codexRuntimeRoot, version, "bin", process.platform === "win32" ? "node.exe" : "node"));
      }
    } catch {
      // The system Node command below remains a cross-platform fallback.
    }
  }
  candidates.push("node");

  for (const candidate of candidates) {
    if (candidate !== "node" && !await fs.access(candidate).then(() => true, () => false)) continue;
    try {
      const { stdout } = await execFileAsync(candidate, ["-e", "require('node:sqlite'); process.stdout.write(process.execPath)"], { windowsHide: true, timeout: 10_000 });
      if (path.isAbsolute(stdout.trim())) return stdout.trim();
    } catch {
      // Continue to the next already-installed runtime; never download implicitly.
    }
  }
  throw new Error("EditorLM tools require an available Node.js runtime with node:sqlite support (22.5 or later). No runtime was downloaded or installed.");
}

export function codexNodeRuntimeRoots(
  platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  if (platform === "win32") {
    return environment.LOCALAPPDATA
      ? [path.join(environment.LOCALAPPDATA, "OpenAI", "Codex", "runtimes", "cua_node")]
      : [];
  }
  if (platform === "darwin") {
    return [path.join(home, "Library", "Application Support", "OpenAI", "Codex", "runtimes", "cua_node")];
  }
  const dataRoot = environment.XDG_DATA_HOME || path.join(home, ".local", "share");
  return [path.join(dataRoot, "OpenAI", "Codex", "runtimes", "cua_node")];
}

export async function nodeRuntimeSupportsSqlite(command: string): Promise<boolean> {
  try {
    await execFileAsync(command, ["-e", "require('node:sqlite')"], { windowsHide: true, timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}
