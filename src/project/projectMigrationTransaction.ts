import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isMigrationRunning } from "./projectMigrationGate.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileSha256, withRegistryLock } from "../sources/sourceRegistry.js";
import { migrationActive, migrationDirectory, optionalJson } from "./projectMigrationInspection.js";

export interface Change { path: string; before: string | null; after: string | null }
export interface MigrationJournal { schemaVersion: 1; operationId: string; state: "preparing" | "prepared" | "applying" | "completed" | "restoring" | "restored"; changes: Change[]; applying?: string; applied: string[]; warnings: string[]; baseline: Record<string, string> }
export function migrationPath(root: string, relative: string): string {
  if (!relative || /[\\:\0]/.test(relative) || relative.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid migration path.");
  return path.join(root, ...relative.split("/"));
}
export async function assertMigrationPath(root: string, relative: string): Promise<void> {
  migrationPath(root, relative);
  let current = root;
  for (const part of relative.split("/")) {
    current = path.join(current, part);
    try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error(`Migration refuses a symbolic link: ${relative}`); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  }
}
export async function atomicMigrationWrite(file: string, bytes: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, "wx");
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  try { await fs.rename(temporary, file); } catch (error) { await fs.rm(temporary, { force: true }); throw error; }
}
export async function migrationSnapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(relative: string) {
    for (const entry of await fs.readdir(relative ? migrationPath(root, relative) : root, { withFileTypes: true })) {
      const key = relative ? `${relative}/${entry.name}` : entry.name;
      if (key === migrationDirectory || key === ".git" || key === "node_modules") continue;
      if (entry.isSymbolicLink()) throw new Error(`Migration does not follow symbolic links: ${key}`);
      if (entry.isDirectory()) await visit(key);
      else if (entry.isFile()) result[key] = await fileSha256(migrationPath(root, key));
      else throw new Error(`Unsupported filesystem entry: ${key}`);
    }
  }
  await visit(""); return result;
}
export function shellFile(file: string): boolean {
  if (/^\.editorlm\/(?:usage\.sqlite(?:-wal|-shm|-journal)?|query-usage\.jsonl|project-identity\.json)$/.test(file)) return false;
  return ["AGENTS.md", "CLAUDE.md", ".gitignore"].includes(file)
    || [".agents/", ".claude/", ".github/", ".vscode/", ".editorlm/state/", ".editorlm/tools/", ".editorlm/skills/"].some(prefix => file.startsWith(prefix))
    || file.startsWith(".editorlm/") && file.split("/").length === 2 && !file.startsWith(".editorlm/index.sqlite")
    || file === ".editorlm/knowledge/corpus/CORPUS_MAP.md";
}
export async function stageExistingShell(root: string, stage: string, baseline: Record<string, string>): Promise<void> {
  for (const file of Object.keys(baseline).filter(shellFile)) {
    const target = migrationPath(stage, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(migrationPath(root, file), target);
  }
}
export async function snapshotSqlite(root: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const database = new DatabaseSync(path.join(root, ".editorlm/index.sqlite"), { readOnly: true });
  try {
    if (database.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw new Error("The embedding index failed integrity verification.");
    database.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally { database.close(); }
  const check = new DatabaseSync(target, { readOnly: true });
  try { if (check.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw new Error("SQLite backup failed verification."); }
  finally { check.close(); }
}
export async function writeJournal(directory: string, journal: MigrationJournal): Promise<void> {
  await atomicMigrationWrite(path.join(directory, "journal.json"), JSON.stringify(journal, null, 2) + "\n");
}
export async function prepareMigrationChanges(root: string, directory: string, journal: MigrationJournal): Promise<void> {
  const stage = path.join(directory, "stage");
  const prepared = await migrationSnapshot(stage);
  const paths = new Set([...Object.keys(journal.baseline).filter(file => shellFile(file) || prepared[".editorlm/index.sqlite"] && /^\.editorlm\/index\.sqlite(?:-wal|-shm)?$/.test(file)), ...Object.keys(prepared)]);
  journal.changes = [...paths].sort().flatMap(file => {
    const before = journal.baseline[file] ?? null, after = prepared[file] ?? null;
    return before === after ? [] : [{ path: file, before, after }];
  });
  for (const change of journal.changes) if (change.before !== null) {
    const backup = migrationPath(path.join(directory, "backup"), change.path);
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.copyFile(migrationPath(root, change.path), backup);
    if (await fileSha256(backup) !== change.before) throw new Error(`Backup changed during copy: ${change.path}`);
  }
  journal.state = "prepared";
  await writeJournal(directory, journal);
}
async function fingerprint(file: string): Promise<string | null> {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Migration target is not a regular file.");
    return await fileSha256(file);
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export async function applyMigrationChanges(root: string, directory: string, journal: MigrationJournal, afterChange?: (change: Change) => Promise<void>): Promise<void> {
  const current = await migrationSnapshot(root);
  if (JSON.stringify(Object.entries(current).sort()) !== JSON.stringify(Object.entries(journal.baseline).sort())) throw new Error("Project files changed during upgrade preparation. Restore the transaction and retry.");
  journal.state = "applying"; await writeJournal(directory, journal);
  for (const change of journal.changes) {
    await assertMigrationPath(root, change.path);
    const target = migrationPath(root, change.path);
    if (await fingerprint(target) !== change.before) throw new Error(`Project file changed: ${change.path}`);
    journal.applying = change.path; await writeJournal(directory, journal);
    if (change.after === null) await fs.unlink(target);
    else {
      const prepared = await fs.readFile(migrationPath(path.join(directory, "stage"), change.path));
      if (createHash("sha256").update(prepared).digest("hex") !== change.after) throw new Error("Prepared data changed.");
      await atomicMigrationWrite(target, prepared);
    }
    journal.applied.push(change.path); delete journal.applying; await writeJournal(directory, journal);
    await afterChange?.(change);
  }
  const expected = { ...journal.baseline };
  for (const change of journal.changes) {
    if (change.after === null) delete expected[change.path]; else expected[change.path] = change.after;
  }
  const verified = await migrationSnapshot(root);
  if (JSON.stringify(Object.entries(expected).sort()) !== JSON.stringify(Object.entries(verified).sort())) throw new Error("Project content changed during upgrade; restore the transaction before continuing.");
}
/** Inspect Windows cloud-placeholder metadata before any full-content snapshot.
 * Never hydrate sources or artifacts as a side effect of preservation checks. */
export async function assertLocalMigrationFiles(root: string): Promise<void> {
  if (process.platform !== "win32") return;
  const literal = root.replaceAll("'", "''");
  const script = `$ErrorActionPreference='Stop'; $pending=[Collections.Generic.Stack[string]]::new(); $pending.Push('${literal}'); $excluded=@((Join-Path '${literal}' '.git'),(Join-Path '${literal}' 'node_modules'),(Join-Path '${literal}' '.editorlm/migrations')); if (((Get-Item -LiteralPath '${literal}' -Force).Attributes.value__ -band 0x441000) -ne 0) { Write-Output 'cloud-placeholder'; exit 0 }; while($pending.Count -gt 0) { foreach($entry in Get-ChildItem -LiteralPath $pending.Pop() -Force) { if ($entry.FullName -in $excluded) { continue }; if (($entry.Attributes.value__ -band 0x441000) -ne 0) { Write-Output 'cloud-placeholder'; exit 0 }; if ($entry.PSIsContainer -and $entry.LinkType -notin @('SymbolicLink','Junction')) { $pending.Push($entry.FullName) } } }`;
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { windowsHide: true, timeout: 60_000 });
  if (stdout.trim()) throw Object.assign(new Error("Project contains online-only files. Make the project available offline and wait for synchronization before upgrading."),
    { code: "project_files_online_only", publicMessage: true });
}

/** Bind ownership to the OS process incarnation, not a recyclable PID. */
export async function migrationProcessStart(pid: number): Promise<string> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid upgrade process identifier.");
  const command = process.platform === "win32"
    ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; (Get-Process -Id ${pid}).StartTime.ToUniversalTime().Ticks`]] as const
    : ["ps", ["-p", String(pid), "-o", "lstart="]] as const;
  const { stdout } = await promisify(execFile)(command[0], [...command[1]], { windowsHide: true, timeout: 10_000 });
  if (!stdout.trim()) throw new Error("Could not verify the upgrade process start time.");
  return stdout.trim();
}
/** Rollback accepts only the exact before/after state, never overwrites later user edits. */
export async function restoreMigration(root: string): Promise<MigrationJournal> {
  await assertMigrationPath(root, migrationDirectory);
  const active = await optionalJson(path.join(root, migrationActive));
  if (!active || !/^[a-f0-9-]{36}$/.test(active.operationId)) throw new Error("No valid migration recovery record.");
  const directory = migrationPath(root, `${migrationDirectory}/${active.operationId}`);
  return withRegistryLock(directory, () => restoreMigrationUnlocked(root));
}
async function restoreMigrationUnlocked(root: string): Promise<MigrationJournal> {
  const active = await optionalJson(path.join(root, migrationActive));
  if (!active || !/^[a-f0-9-]{36}$/.test(active.operationId)) throw new Error("No valid migration recovery record.");
  if (isMigrationRunning(root)) throw new Error("An upgrade is still active in this window.");
  try {
    process.kill(active.pid, 0);
    if (active.pid !== process.pid && (!active.ownerStartedAt || active.ownerStartedAt === await migrationProcessStart(active.pid))) {
      throw new Error("Another upgrade process is still active. Close its window before restoring.");
    }
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  const directory = migrationPath(root, `${migrationDirectory}/${active.operationId}`);
  const journal = await optionalJson(path.join(directory, "journal.json")) as MigrationJournal;
  if (!journal || journal.operationId !== active.operationId || journal.schemaVersion !== 1) throw new Error("Invalid recovery journal.");
  if (!Array.isArray(journal.changes) || !Array.isArray(journal.applied) || journal.changes.some(change =>
    typeof change.path !== "string" || ![change.before, change.after].every(value => value === null || /^[a-f0-9]{64}$/.test(value)))) throw new Error("Invalid recovery changes.");
  const touched = new Set([...journal.applied, ...(journal.applying ? [journal.applying] : [])]);
  journal.state = "restoring"; await writeJournal(directory, journal);
  for (const change of [...journal.changes].reverse()) {
    if (!touched.has(change.path)) continue;
    await assertMigrationPath(root, change.path);
    const target = migrationPath(root, change.path), current = await fingerprint(target);
    if (current === change.before) continue;
    if (current !== change.after) throw new Error(`Recovery conflict; preserve the newer file: ${change.path}`);
    if (change.before === null) await fs.unlink(target);
    else {
      const backup = await fs.readFile(migrationPath(path.join(directory, "backup"), change.path));
      if (createHash("sha256").update(backup).digest("hex") !== change.before) throw new Error(`Damaged backup: ${change.path}`);
      await atomicMigrationWrite(target, backup);
    }
  }
  journal.state = "restored"; await writeJournal(directory, journal);
  await fs.unlink(path.join(root, migrationActive));
  return journal;
}
