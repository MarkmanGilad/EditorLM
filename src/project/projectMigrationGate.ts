import * as path from "node:path";
import { inspectProjectMigration, type MigrationInspection } from "./projectMigrationInspection.js";
import { readSourceRegistry } from "../sources/sourceRegistry.js";

export interface MigrationHold { operationId: string; sourceId: string; versionId: string; reason: string; artifacts: string[]; nextAction: string }
const running = new Set<string>();
export class ProjectMigrationError extends Error {
  readonly publicMessage = true;
  constructor(readonly code: string, message: string) { super(message); }
}
export function setMigrationRunning(root: string, value: boolean): void {
  if (value) running.add(path.resolve(root)); else running.delete(path.resolve(root));
}
export function isMigrationRunning(root: string): boolean { return running.has(path.resolve(root)); }
export function migrationStoragePath(relative: string): boolean { return relative.replace(/\\/g, "/").startsWith(".editorlm/migrations/"); }
export function migrationStatus(inspection: MigrationInspection) {
  return { migration: inspection, nextAction: inspection.state === "upgrade_available" ? "editorlm.upgradeProject" : "editorlm.recoverProjectUpgrade" };
}
export async function assertProjectMigrationReady(root: string): Promise<void> {
  if (isMigrationRunning(root)) throw new ProjectMigrationError("project_upgrade_in_progress", "Project upgrade is in progress.");
  const result = await inspectProjectMigration(root);
  if (result.state === "current" || result.state === "uninitialized") return;
  const code = result.state === "upgrade_available" ? "project_upgrade_required" : result.state === "recovery_required" ? "project_recovery_required" : "project_format_unsupported";
  throw new ProjectMigrationError(code, `${result.reasons.join(" ")} ${result.state === "upgrade_available" ? "Use Upgrade Project in the EditorLM panel." : "Preserve the project and resolve the reported problem before continuing."}`);
}
export async function projectMigrationReady(root: string): Promise<boolean> {
  try { await assertProjectMigrationReady(root); return true; } catch (error) { if (error instanceof ProjectMigrationError) return false; throw error; }
}
export function recordMigrationHold(record: any): MigrationHold | undefined {
  if (!record || record.migrationHold === undefined) return undefined;
  const hold = record.migrationHold;
  if (!hold || typeof hold.reason !== "string") throw new ProjectMigrationError("source_migration_hold", "Source correction binding needs recovery.");
  return hold;
}
export async function assertSourceMigrationReady(root: string, source: string): Promise<void> {
  await assertProjectMigrationReady(root);
  const hold = recordMigrationHold((await readSourceRegistry(root)).sources[source.normalize("NFC")]);
  if (hold) throw new ProjectMigrationError("source_migration_hold", `${hold.reason} ${hold.nextAction}`);
}
