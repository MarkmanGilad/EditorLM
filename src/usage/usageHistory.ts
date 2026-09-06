import * as fs from "node:fs";
import { inProject, type UsageAgent } from "./usageRecords.js";

export interface HistoryFile { file: string; agent: UsageAgent }
export interface SelectedHistoryFile extends HistoryFile { priority: number; modified: number }
const MAX_HEADER_BYTES = 128 * 1024;
const MAX_PROBE_BYTES = 16 * 1024 * 1024;

/** Selection hint only: token attribution still checks each record's actual project. */
export function probeHistoryProject(file: string, agent: UsageAgent, root: string, limit = MAX_HEADER_BYTES): { matches?: boolean; bytes: number } {
  if (limit <= 0) return { bytes: 0 };
  let fd: number | undefined, bytes = 0;
  try {
    fd = fs.openSync(file, "r");
    let pending = Buffer.alloc(0);
    while (bytes < Math.min(limit, MAX_HEADER_BYTES)) {
      const buffer = Buffer.alloc(Math.min(8192, limit - bytes, MAX_HEADER_BYTES - bytes));
      const n = fs.readSync(fd, buffer, 0, buffer.length, bytes);
      if (!n) break;
      bytes += n; pending = Buffer.concat([pending, buffer.subarray(0, n)]);
      let end: number;
      while ((end = pending.indexOf(10)) >= 0) {
        const line = pending.subarray(0, end); pending = pending.subarray(end + 1);
        try {
          const record = JSON.parse(line.toString("utf8").replace(/^\uFEFF/, ""));
          const cwd = agent === "Codex" && ["session_meta", "turn_context"].includes(record?.type)
            ? record.payload?.cwd : agent === "Claude" ? record?.cwd : undefined;
          if (typeof cwd === "string") return { matches: inProject(cwd, root), bytes };
        } catch { /* A malformed or incomplete header is not proof of another project. */ }
      }
    }
  } catch { /* Leave unreadable/unidentified history eligible for the fallback scan. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return { bytes };
}

/** Probe newest headers first, outside the body-import budget. Never discard mixed-folder histories. */
export function prioritizeHistory(files: HistoryFile[], root: string,
  knownProject: (file: string, stat: fs.Stats) => boolean = () => false): SelectedHistoryFile[] {
  const candidates = files.flatMap(entry => {
    try {
      const stat = fs.lstatSync(entry.file);
      if (!stat.isFile() || stat.isSymbolicLink()) return [];
      return [{ ...entry, stat }];
    } catch { return []; }
  }).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || a.file.localeCompare(b.file));
  let remaining = MAX_PROBE_BYTES;
  return candidates.map(entry => {
    let priority = 0;
    if (entry.agent !== "Embedding") {
      const known = knownProject(entry.file, entry.stat);
      const probe = known ? { matches: true, bytes: 0 } : probeHistoryProject(entry.file, entry.agent, root, remaining);
      remaining -= probe.bytes;
      priority = probe.matches === true ? 1 : probe.matches === false ? 3 : 2;
    }
    return { file: entry.file, agent: entry.agent, priority, modified: entry.stat.mtimeMs };
  }).sort((a, b) => a.priority - b.priority || b.modified - a.modified || a.file.localeCompare(b.file));
}
