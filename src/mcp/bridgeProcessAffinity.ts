import { readFile } from "node:fs/promises";

/** Cloud MCP children must use their owning extension host, not the newest tab.
 * Read only kernel process metadata; never inspect command lines or credentials.
 * This is routing, not authorization: the existing project and secret checks stay.
 */
export async function bridgeAncestorPids(
  platform: string = process.platform,
  parentPid = process.ppid,
  readStat: (pid: number) => Promise<string> = pid => readFile(`/proc/${pid}/stat`, "utf8"),
): Promise<number[]> {
  if (platform !== "linux") return [];
  const ancestors: number[] = [];
  let pid = parentPid;
  while (Number.isSafeInteger(pid) && pid > 1 && ancestors.length < 64 && !ancestors.includes(pid)) {
    ancestors.push(pid);
    let value: string;
    try { value = await readStat(pid); } catch { break; }
    // comm is parenthesized and may itself contain spaces or parentheses.
    const close = value.lastIndexOf(")");
    if (close < 0 || value.slice(0, value.indexOf(" ")) !== String(pid)) break;
    const fields = value.slice(close + 1).trim().split(/\s+/);
    if (!/^[0-9]+$/.test(fields[1] ?? "")) break;
    pid = Number(fields[1]);
  }
  return ancestors;
}
