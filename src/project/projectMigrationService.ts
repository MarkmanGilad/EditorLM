import { prepareMigrationIndex } from "./projectMigrationIndex.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { adaptMigrationRegistry } from "./projectMigrationAdapters.js";
import { inspectProjectMigration, migrationActive, migrationDirectory, migrationReceipt, optionalJson } from "./projectMigrationInspection.js";
import { setMigrationRunning, isMigrationRunning, ProjectMigrationError } from "./projectMigrationGate.js";
import { assertMigrationPath, atomicMigrationWrite, migrationSnapshot, stageExistingShell, snapshotSqlite, prepareMigrationChanges, applyMigrationChanges, writeJournal, type MigrationJournal, type Change } from "./projectMigrationTransaction.js";
import { readSourceRegistry, renderCorpus } from "../sources/sourceRegistry.js";

export interface MigrationOptions {
  prepareShell(stage: string): Promise<void>;
  afterChange?(change: Change): Promise<void>;
}
export async function upgradeExistingProject(root: string, options: MigrationOptions): Promise<MigrationJournal> {
  if (isMigrationRunning(root)) throw new ProjectMigrationError("project_upgrade_in_progress", "Upgrade already running.");
  const inspection = await inspectProjectMigration(root);
  if (inspection.state !== "upgrade_available") throw new Error(`Project cannot be upgraded: ${inspection.state}`);
  const raw = await optionalJson(path.join(root, ".editorlm/state/source-registry.json"));
  for (const record of Object.values(raw?.sources ?? {}) as any[]) {
    if (Object.values(record.activeOperations ?? {}).some(Boolean)) throw new Error("Source work is active. Let it stop and reload before upgrading.");
  }
  for (const lock of [".editorlm/state/source-registry.lock", ".editorlm/state/source-registry.json.lock"]) {
    if (await fs.lstat(path.join(root, lock)).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) throw new Error("The source registry is locked. Stop active work and reload.");
  }
  await assertMigrationPath(root, migrationDirectory);
  const operationId = randomUUID(), directory = path.join(root, migrationDirectory, operationId);
  await fs.mkdir(path.dirname(path.join(root, migrationActive)), { recursive: true });
  await fs.mkdir(directory, { recursive: true });
  const journal: MigrationJournal = { schemaVersion: 1, operationId, state: "preparing", changes: [], applied: [], warnings: [], baseline: {} };
  await writeJournal(directory, journal);
  await fs.writeFile(path.join(root, migrationActive), JSON.stringify({ operationId, pid: process.pid }), { flag: "wx" });
  setMigrationRunning(root, true);
  try {
    await fs.mkdir(directory, { recursive: true });
    const indexSnapshot = path.join(directory, "sqlite-backup/index.sqlite");
    const indexExists = await fs.stat(path.join(root, ".editorlm/index.sqlite")).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; });
    if (indexExists) await snapshotSqlite(root, indexSnapshot);
    const baseline = await migrationSnapshot(root);
    journal.baseline = baseline;
    await writeJournal(directory, journal);
    const stage = path.join(directory, "stage");
    await fs.mkdir(stage);
    await stageExistingShell(root, stage, baseline);

    const adapted = await adaptMigrationRegistry(root, stage, operationId);
    journal.warnings.push(...adapted.warnings);
    if (indexExists) await prepareMigrationIndex(indexSnapshot, stage, adapted.registry);
    await options.prepareShell(stage);
    await atomicMigrationWrite(path.join(stage, ".editorlm/knowledge/corpus/CORPUS_MAP.md"), renderCorpus(adapted.registry));
    await atomicMigrationWrite(path.join(stage, migrationReceipt), JSON.stringify({ schemaVersion: 1, operationId, completedAt: new Date().toISOString(), warnings: journal.warnings }) + "\n");
    await readSourceRegistry(stage);
    const preparedInspection = await inspectProjectMigration(stage);
    if (preparedInspection.state !== "current") throw new Error(`Prepared project is not compatible: ${preparedInspection.reasons.join(" ")}`);
    await prepareMigrationChanges(root, directory, journal);
    for (const change of journal.changes) if (change.after === null) journal.warnings.push(`Retired file retained in backup: ${change.path}`);
    await writeJournal(directory, journal);
    await applyMigrationChanges(root, directory, journal, options.afterChange);
    await readSourceRegistry(root);
    journal.state = "completed"; await writeJournal(directory, journal);
    await fs.unlink(path.join(root, migrationActive));
    return journal;
  } finally { setMigrationRunning(root, false); }
}
