import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { editorLmApplicationDataRoot } from "../core/usageConsent.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import type { ClaudeGuidanceConfig } from "./claudeGuidanceRegistration.js";

export const portableLauncherNames = ["claude-guidance.ps1", "claude-guidance.sh"] as const;
export function localGuidanceDirectory(project: string, root = join(editorLmApplicationDataRoot(), "EditorLM", "claude-guidance")): string {
  const canonical = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
  return join(root, createHash("sha256").update(canonical, "utf8").digest("hex"));
}
// No account data, machine paths, or complete guidance are stored in the project.
export const windowsGuidanceLauncher = String.raw`param([ValidateSet('workflow','skill','mcp')][string]$Kind, [string]$Name)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
try {
  $project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $key = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($project.ToLowerInvariant())) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
  $binding = Join-Path $env:LOCALAPPDATA ('EditorLM/claude-guidance/' + $key + '/binding.json')
  $config = Get-Content -LiteralPath $binding -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($config.project -ine $project) { throw 'wrong_project' }
  if ($Kind -eq 'mcp') { & $config.node (Join-Path (Split-Path $config.loader) 'server.js') --bridge-registry $config.registry --agent-host claude-code --project-root $project }
  elseif ($config.mode -ne 'native') { throw 'native_guidance_disabled' }
  elseif ($Kind -eq 'workflow') { & $config.node $config.loader --bridge-registry $config.registry --project-root $project --workflow }
  elseif ($Kind -eq 'skill' -and $Name -cmatch '^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$') { & $config.node $config.loader --bridge-registry $config.registry --project-root $project --skill $Name }
  else { throw 'invalid_request' }
  exit $LASTEXITCODE
} catch { [Console]::Error.WriteLine('EditorLM local registration is unavailable. Open this project in EditorLM and repair the Claude connection.'); exit 1 }
`;
export const posixGuidanceLauncher = String.raw`#!/bin/sh
set -eu
project=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
key=$(printf '%s' "$project" | shasum -a 256 | cut -d ' ' -f 1)
case "$(uname -s)" in
  Darwin) base="$HOME/Library/Application Support" ;;
  *) base="\${XDG_DATA_HOME:-$HOME/.local/share}" ;;
esac
binding="$base/EditorLM/claude-guidance/$key/launch.sh"
if [ ! -f "$binding" ]; then
  echo 'EditorLM local registration is unavailable. Open this project in EditorLM and repair the Claude connection.' >&2
  exit 1
fi
exec /bin/sh "$binding" "$project" "$@"
`.replace("\\${", "${");
export function portableGuidanceInvocation(kind: "workflow" | "skill" | "mcp", name?: string, platform = process.platform): { command: string; args: string[] } {
  const prefix = "${CLAUDE_PROJECT_DIR}/.editorlm/tools/";
  return platform === "win32"
    ? { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", prefix + portableLauncherNames[0], "-Kind", kind, ...(name ? ["-Name", name] : [])] }
    : { command: "/bin/sh", args: [prefix + portableLauncherNames[1], kind, ...(name ? [name] : [])] };
}
export async function writeLocalGuidanceBinding(config: ClaudeGuidanceConfig, root?: string): Promise<boolean> {
  const directory = localGuidanceDirectory(config.project, root);
  await fs.mkdir(directory, { recursive: true });
  if ((await fs.lstat(directory)).isSymbolicLink()) throw Error("claude_guidance_unsafe_path");
  const file = join(directory, "binding.json"), body = JSON.stringify(config);
  const before = await fs.readFile(file, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  if (before === body) return false;
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const command = [config.node, config.loader, "--bridge-registry", config.registry, "--project-root", config.project].map(quote).join(" ");
  const mcp = [config.node, join(dirname(config.loader), "server.js"), "--bridge-registry", config.registry, "--agent-host", "claude-code", "--project-root", config.project].map(quote).join(" ");
  const shell = `#!/bin/sh\nset -eu\n[ "$1" = ${quote(config.project)} ] || exit 1\nshift\ncase "$1" in\nmcp) exec ${mcp} ;;\nworkflow) [ ${quote(config.mode)} = native ] && exec ${command} --workflow ;;\nskill) [ ${quote(config.mode)} = native ] && exec ${command} --skill "$2" ;;\n*) exit 1 ;;\nesac\n`;
  await atomicReplace(join(directory, "launch.sh"), shell);
  await atomicReplace(file, body);
  return true;
}
export async function removeLocalGuidanceBinding(project: string, root?: string): Promise<void> {
  const directory = localGuidanceDirectory(project, root);
  for (const name of ["binding.json", "launch.sh"]) await fs.rm(join(directory, name), { force: true });
}
export async function installPortableGuidanceLaunchers(project: string): Promise<void> {
  const directory = join(project, ".editorlm", "tools");
  await fs.mkdir(directory, { recursive: true });
  if ((await fs.lstat(directory)).isSymbolicLink()) throw Error("claude_guidance_unsafe_path");
  for (const [i, body] of [windowsGuidanceLauncher, posixGuidanceLauncher].entries()) {
    const file = join(directory, portableLauncherNames[i]);
    const before = await fs.readFile(file, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    if (before !== undefined && before !== body) throw Error("claude_guidance_launcher_modified");
    if (before === undefined) await atomicReplace(file, body);
  }
}
