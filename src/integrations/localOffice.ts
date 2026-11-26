import { execFile, spawn } from "node:child_process";
import { access, lstat, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { officeWorkFile, OfficeError } from "../gateway/officeClient.js";

const run = promisify(execFile);
export type OfficeApp = "word" | "excel" | "powerpoint";

const applications: Record<OfficeApp, { exe: string; bundle: string; registry: string; progId: string }> = {
  word: { exe: "WINWORD.EXE", bundle: "com.microsoft.Word", registry: "Word", progId: "Word.Application" },
  excel: { exe: "EXCEL.EXE", bundle: "com.microsoft.Excel", registry: "Excel", progId: "Excel.Application" },
  powerpoint: { exe: "POWERPNT.EXE", bundle: "com.microsoft.Powerpoint", registry: "PowerPoint", progId: "PowerPoint.Application" },
};

/** Documents each application opens; legacy formats open, but agent editing needs the current format. */
export const officeExtensions: Record<OfficeApp, string[]> = {
  word: [".docx", ".doc", ".dotx", ".rtf"],
  excel: [".xlsx", ".xls", ".xltx"],
  powerpoint: [".pptx", ".ppt", ".potx"],
};

/** Templates offered when creating a document; personal Office folders offer template formats only. */
export const templateExtensions: Record<OfficeApp, { project: string[]; personal: string[] }> = {
  word: { project: [".dotx", ".docx"], personal: [".dotx"] },
  excel: { project: [".xltx", ".xlsx"], personal: [".xltx"] },
  powerpoint: { project: [".potx", ".pptx"], personal: [".potx"] },
};

export function officeAppFor(file: string): OfficeApp | undefined {
  const extension = path.extname(file).toLowerCase();
  return (Object.keys(officeExtensions) as OfficeApp[]).find(app => officeExtensions[app].includes(extension));
}

function inside(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** An Office file inside the project's work/ (editable) or sources/ (read-only) tree, without links. */
export async function projectOfficeFile(root: string, file: string, area: "work" | "sources"): Promise<{ file: string; app: OfficeApp }> {
  root = path.resolve(root); file = path.resolve(file);
  const app = officeAppFor(file);
  if (!app || !inside(path.join(root, area), file)) throw new OfficeError(area === "work" ? "office_work_file_required" : "office_source_file_required");
  let part = root;
  for (const component of path.relative(root, file).split(path.sep)) {
    part = path.join(part, component);
    const info = await lstat(part);
    if (info.isSymbolicLink() || (part === file ? !info.isFile() : !info.isDirectory())) throw new OfficeError("office_work_file_required");
  }
  return { file, app };
}

async function windowsApplication(app: OfficeApp): Promise<string | undefined> {
  const registry = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
  const { exe } = applications[app];
  for (const hive of ["HKCU", "HKLM"]) {
    try {
      const key = hive + "\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe;
      const { stdout } = await run(registry, ["query", key, "/ve"], { windowsHide: true });
      const application = /\bREG_SZ\s+([^\r\n]+)/i.exec(stdout)?.[1]?.trim().replace(/^"|"$/g, "") || "";
      if (!path.isAbsolute(application) || path.basename(application).toUpperCase() !== exe) continue;
      await access(application);
      return application;
    } catch { continue; }
  }
  return undefined;
}

// Opens read-only inside the user's running application (or starts it) so a protected
// source cannot be saved over. The path travels in an environment variable, never in code.
const readOnlyScript: Record<OfficeApp, string> = {
  word: "$a.Visible=$true; [void]$a.Documents.Open($env:EDITORLM_OFFICE_PATH, $false, $true); $a.Activate()",
  excel: "$a.Visible=$true; [void]$a.Workbooks.Open($env:EDITORLM_OFFICE_PATH, 0, $true)",
  powerpoint: "[void]$a.Presentations.Open($env:EDITORLM_OFFICE_PATH, -1, 0, -1)",
};

async function openReadOnlyWindows(app: OfficeApp, file: string): Promise<void> {
  const { progId } = applications[app];
  const script = `$ErrorActionPreference='Stop'; try { $a=[Runtime.InteropServices.Marshal]::GetActiveObject('${progId}') } catch { $a=New-Object -ComObject '${progId}' }; ${readOnlyScript[app]}`;
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    await run(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 60_000, env: { ...process.env, EDITORLM_OFFICE_PATH: file } });
  } catch { throw new OfficeError("office_local_unavailable"); }
}

/** Open a validated file in the installed Office application; read-only is Windows-only. */
export async function openOfficeFile(file: string, app: OfficeApp, readOnly = false): Promise<void> {
  if (process.platform === "darwin") {
    if (readOnly) throw new OfficeError("office_read_only_unavailable");
    try { await run("/usr/bin/open", ["-b", applications[app].bundle, file]); return; }
    catch { throw new OfficeError("office_local_unavailable"); }
  }
  if (process.platform !== "win32") throw new OfficeError("office_local_unavailable");
  if (readOnly) return openReadOnlyWindows(app, file);
  const application = await windowsApplication(app);
  if (!application) throw new OfficeError("office_local_unavailable");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(application, [file], { detached: true, stdio: "ignore" });
    child.once("error", () => reject(new OfficeError("office_local_unavailable")));
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

export async function openLocalOffice(root: string, filename: string): Promise<void> {
  const { file } = await officeWorkFile(root, filename);
  await openOfficeFile(file, officeAppFor(file)!);
}

function expandWindows(value: string): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? process.env[name.toUpperCase()] ?? whole);
}

/** Folders where the user saved personal Office templates ("File > New > Personal"). */
export async function personalTemplateFolders(app: OfficeApp): Promise<string[]> {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const registry = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    try {
      const key = `HKCU\\Software\\Microsoft\\Office\\16.0\\${applications[app].registry}\\Options`;
      const { stdout } = await run(registry, ["query", key, "/v", "PersonalTemplates"], { windowsHide: true });
      const value = /PersonalTemplates\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(stdout)?.[1]?.trim();
      if (value) candidates.push(expandWindows(value));
    } catch { /* No custom location configured. */ }
    candidates.push(path.join(homedir(), "Documents", "Custom Office Templates"));
    if (process.env.OneDrive) candidates.push(path.join(process.env.OneDrive, "Documents", "Custom Office Templates"));
  } else if (process.platform === "darwin") {
    const content = path.join(homedir(), "Library", "Group Containers", "UBF8T346G9.Office");
    candidates.push(path.join(content, "User Content.localized", "Templates.localized"), path.join(content, "User Content", "Templates"));
  }
  const folders: string[] = [];
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isDirectory() && !folders.some(folder => path.resolve(folder).toLowerCase() === path.resolve(candidate).toLowerCase())) folders.push(candidate);
    } catch { /* Missing folder: nothing to offer. */ }
  }
  return folders;
}

/** Template files under a folder, two levels deep, excluding Office's own Normal and macro templates. */
export async function listTemplates(folder: string, extensions: string[], depth = 2): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try { entries = await readdir(folder, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (entry.name.startsWith("~$") || entry.name.startsWith(".")) continue;
    const full = path.join(folder, entry.name);
    if (entry.isDirectory() && depth > 1) found.push(...await listTemplates(full, extensions, depth - 1));
    else if (entry.isFile() && extensions.includes(path.extname(entry.name).toLowerCase()) && !/^normal\.dot/i.test(entry.name)) found.push(full);
  }
  return found.sort((a, b) => a.localeCompare(b));
}
