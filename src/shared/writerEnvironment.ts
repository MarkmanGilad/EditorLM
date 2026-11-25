import { execFile } from "node:child_process";
import * as path from "node:path";
import { promisify } from "node:util";
import { writerEnvironmentProbe } from "./writerEnvironmentProbe.js";

type Environment = { rendererEnvironment: unknown; fontEnvironment: unknown } | null;
const exec = promisify(execFile);
const stable = (value: any): string => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

/** Fixed, isolated Python code: no project imports, Office launch, rendering or writes. */
export function writerEnvironmentPlatformIssue(platform: NodeJS.Platform = process.platform) {
  return platform === "win32" || platform === "darwin" || platform === "linux" ? undefined : {
    code: "writer_environment_unsupported_platform",
    message: "Writer/Calc review mapping is supported only on Linux, Windows and macOS. This platform cannot verify the rendering environment.",
  };
}

/** Use the same private-runtime alias as cloud managed tools; never fall back to PATH Python. */
export function writerProbeExecutable(platform: NodeJS.Platform = process.platform, environment: NodeJS.ProcessEnv = process.env): string | undefined {
  if (environment.EDITORLM_DESKTOP_SESSION_FILE && environment.EDITORLM_DESKTOP_PYTHON) return environment.EDITORLM_DESKTOP_PYTHON;
  const paths = platform === "win32" ? path.win32 : path.posix;
  const home = environment.HOME;
  const base = platform === "win32" ? environment.LOCALAPPDATA
    : platform === "darwin" && home ? paths.join(home, "Library", "Application Support")
    : platform === "linux" ? environment.XDG_DATA_HOME || (home ? paths.join(home, ".local", "share") : undefined) : undefined;
  if (!base || !paths.isAbsolute(base)) return undefined;
  return paths.join(base, "EditorLM", "runtime", "python-3.12.10", ...(platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python3"]));
}

export async function probeWriterEnvironment(platform: NodeJS.Platform = process.platform): Promise<Environment> {
  const issue = writerEnvironmentPlatformIssue(platform);
  if (issue) throw Object.assign(new Error(issue.message), { code: issue.code, publicMessage: true });
  const executable = writerProbeExecutable(platform);
  if (!executable) return null;
  const result = await exec(executable, ["-I", "-B", "-c", writerEnvironmentProbe], { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(result.stdout);
}

/** One fresh probe shared only within one read/publication check, never cached across operations. */
export function createWriterEnvironmentValidator(probe: () => Promise<Environment> = probeWriterEnvironment) {
  let current: Promise<Environment> | undefined;
  return async (state: any): Promise<boolean> => {
    const calc = state?.identity?.kind === "calc-pdf";
    if ((!calc && state?.identity?.kind !== "writer-pdf") || state.identity.version !== (calc ? 2 : 6)
      || !state.rendererEnvironment || state.rendererEnvironment.schemaVersion !== 1
      || state.rendererEnvironment.basis !== "file-metadata-v1"
      || !/^[a-f0-9]{64}$/.test(state.rendererEnvironment.sha256 ?? "")
      || !state.fontEnvironment || !Array.isArray(state.fontEnvironment.files)
      || !Array.isArray(state.fontEnvironment.unavailableRoots) || state.fontEnvironment.unavailableRoots.length
      || typeof state.rendererVersion !== "string" || !state.rendererVersion.trim()
      || state.rendererVersion !== state.identity.renderer
      || stable(state.identity.options) !== stable(calc ? { SinglePageSheets: { type: "boolean", value: "true" } } : { ExportNotes: { type: "boolean", value: "false" } })
      || stable(state.options) !== stable(state.identity.options)
      || stable(state.rendererEnvironment) !== stable(state.identity.rendererEnvironment)
      || stable(state.fontEnvironment) !== stable(state.identity.fontEnvironment)) return false;
    try {
      current ??= probe();
      const observed = await current;
      return observed !== null && stable(observed.rendererEnvironment) === stable(state.rendererEnvironment)
        && stable(observed.fontEnvironment) === stable(state.fontEnvironment);
    } catch { return false; }
  };
}
