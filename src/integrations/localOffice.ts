import { execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { officeWorkFile, OfficeError } from "../gateway/officeClient.js";

const run = promisify(execFile);
const applications: Record<string, [string, string]> = {
  ".docx": ["WINWORD.EXE", "com.microsoft.Word"],
  ".xlsx": ["EXCEL.EXE", "com.microsoft.Excel"],
  ".pptx": ["POWERPNT.EXE", "com.microsoft.Powerpoint"],
};

export async function openLocalOffice(root: string, filename: string): Promise<void> {
  const { file, extension } = await officeWorkFile(root, filename);
  const [exe, bundle] = applications[extension];
  if (process.platform === "darwin") {
    try { await run("/usr/bin/open", ["-b", bundle, file]); return; }
    catch { throw new OfficeError("office_local_unavailable"); }
  }
  if (process.platform !== "win32") throw new OfficeError("office_local_unavailable");
  const registry = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
  for (const hive of ["HKCU", "HKLM"]) {
    let application: string;
    try {
      const key = hive + "\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe;
      const { stdout } = await run(registry, ["query", key, "/ve"], { windowsHide: true });
      application = /\bREG_SZ\s+([^\r\n]+)/i.exec(stdout)?.[1]?.trim().replace(/^"|"$/g, "") || "";
      if (!path.isAbsolute(application) || path.basename(application).toUpperCase() !== exe) continue;
      await access(application);
    } catch { continue; }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(application, [file], { detached: true, stdio: "ignore" });
      child.once("error", () => reject(new OfficeError("office_local_unavailable")));
      child.once("spawn", () => { child.unref(); resolve(); });
    });
    return;
  }
  throw new OfficeError("office_local_unavailable");
}
