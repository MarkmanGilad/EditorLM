import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface ProjectStructureMove { from: string; to: string }
export interface ProjectStructureMigrationPlan { moves: ProjectStructureMove[]; conflicts: ProjectStructureMove[] }

const directoryMappings = [
  ["base", "sources/starter"],
  ["examples", "sources/examples"],
  ["templates", "sources/templates"],
  ["draft", "work"],
  ["deliverables", "work"],
] as const;
const fileMappings = [
  ["PROJECT_SUBJECT.md", "work/PROJECT_SUBJECT.md"],
  ["PLAN.md", "work/PLAN.md"],
  ["VERIFICATION.md", "work/VERIFICATION.md"],
] as const;

export async function planProjectStructureMigration(root: string): Promise<ProjectStructureMigrationPlan> {
  const moves: ProjectStructureMove[] = [];
  for (const [from, to] of directoryMappings) {
    await collectFiles(root, from, to, moves);
  }
  for (const [from, to] of fileMappings) {
    if (await exists(path.join(root, from))) moves.push({ from, to });
  }
  moves.sort((a, b) => a.from.localeCompare(b.from));
  const conflicts: ProjectStructureMove[] = [];
  const destinationCounts = new Map<string, number>();
  for (const move of moves) {
    const key = move.to.toLowerCase();
    destinationCounts.set(key, (destinationCounts.get(key) ?? 0) + 1);
  }
  for (const move of moves) {
    const key = move.to.toLowerCase();
    if ((destinationCounts.get(key) ?? 0) > 1 || await exists(path.join(root, ...move.to.split("/")))) conflicts.push(move);
  }
  return { moves, conflicts };
}

export async function executeProjectStructureMigration(root: string, plan: ProjectStructureMigrationPlan): Promise<void> {
  if (plan.conflicts.length > 0) throw new Error("Project structure migration has unresolved path conflicts.");
  const completed: ProjectStructureMove[] = [];
  try {
    for (const move of plan.moves) {
      const source = path.join(root, ...move.from.split("/"));
      const destination = path.join(root, ...move.to.split("/"));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.rename(source, destination);
      completed.push(move);
    }
    await fs.mkdir(path.join(root, "work"), { recursive: true });
    for (const [legacy] of directoryMappings) await removeEmptyDirectories(path.join(root, legacy), root);
    const settingsPath = path.join(root, ".editorlm", "state", "project-settings.json");
    let settings: Record<string, unknown> = {};
    try { settings = JSON.parse(await fs.readFile(settingsPath, "utf8")) as Record<string, unknown>; } catch { /* initialized projects may predate settings */ }
    settings.layoutVersion = 2;
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    await fs.writeFile(path.join(root, ".editorlm", "state", "project-structure-migration.json"), `${JSON.stringify({ at: new Date().toISOString(), moves: plan.moves }, null, 2)}\n`, "utf8");
    const logPath = path.join(root, ".editorlm", "WORK_LOG.md");
    const logEntry = `\n- ${new Date().toISOString()} — Done: Migrated the project to the simplified sources/work layout. Decisions/approvals: User approved the EditorLM structure migration. Exceptions or open gaps: None. Next: Continue work under work/ and keep evidence under sources/ outside the reserved starter, examples, and templates folders.\n`;
    await fs.appendFile(logPath, logEntry, "utf8");
  } catch (error) {
    for (const move of completed.reverse()) {
      try {
        const source = path.join(root, ...move.to.split("/"));
        const destination = path.join(root, ...move.from.split("/"));
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.rename(source, destination);
      } catch { /* preserve the original failure; the migration record is written only on success */ }
    }
    throw error;
  }
}

async function collectFiles(root: string, from: string, to: string, output: ProjectStructureMove[]): Promise<void> {
  const directory = path.join(root, ...from.split("/"));
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const childFrom = `${from}/${entry.name}`;
    const childTo = `${to}/${entry.name}`;
    if (entry.isDirectory()) await collectFiles(root, childFrom, childTo, output);
    else if (entry.isFile()) output.push({ from: childFrom, to: childTo });
  }
}

async function removeEmptyDirectories(directory: string, boundary: string): Promise<void> {
  if (!directory.toLowerCase().startsWith(`${boundary.toLowerCase()}${path.sep}`)) return;
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) if (entry.isDirectory()) await removeEmptyDirectories(path.join(directory, entry.name), boundary);
  try { await fs.rmdir(directory); } catch { /* non-empty directories are preserved */ }
}

async function exists(target: string): Promise<boolean> {
  try { await fs.access(target); return true; } catch { return false; }
}
