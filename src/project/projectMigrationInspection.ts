import { DatabaseSync } from "node:sqlite";
import { sqliteFilePath } from "../shared/projectPaths.js";
import { embeddingIndexSchemaVersion } from "../embedding/models.js";
import { validateCoreSkillDeclaration } from "./coreSkillDeclaration.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readSourceRegistry, RegistryError, registryRelative } from "../sources/sourceRegistry.js";

export type MigrationState = "current" | "uninitialized" | "upgrade_available" | "recovery_required" | "unsupported";
export interface MigrationInspection { state: MigrationState; reasons: string[]; operationId?: string }
export const migrationDirectory = ".editorlm/migrations";
export const migrationActive = `${migrationDirectory}/active.json`;
export const migrationReceipt = ".editorlm/state/project-migration.json";
export const object = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
export async function optionalJson(file: string): Promise<any | undefined> {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
/** Inspection never calls a writer or treats a missing registry as an empty one. */
export async function inspectProjectMigration(root: string): Promise<MigrationInspection> {
  for (let attempt = 0; ; attempt++) {
    try { return await inspectOnce(root); }
    catch (error) {
      const failure = error as NodeJS.ErrnoException & { errcode?: number };
      const transient = ["EBUSY", "EACCES", "EPERM", "EIO", "EMFILE", "ENFILE", "ETXTBSY"].includes(failure.code ?? "")
        || failure.code === "ERR_SQLITE_ERROR" && [5, 6, 10, 14].includes((failure.errcode ?? 0) & 255);
      if (!transient || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}
async function inspectOnce(root: string): Promise<MigrationInspection> {
  try {
    const active = await optionalJson(path.join(root, migrationActive));
    if (active !== undefined) return { state: "recovery_required", reasons: ["An unfinished project upgrade needs recovery."],
      ...(typeof active.operationId === "string" ? { operationId: active.operationId } : {}) };
    const value = await optionalJson(path.join(root, registryRelative));
    if (value === undefined) {
      const initialized = await exists(path.join(root, ".editorlm/PROJECT_MAP.md"));
      return { state: initialized ? "recovery_required" : "uninitialized", reasons: initialized ? ["The existing project's source registry is missing. Preserve the project and restore a verified registry."] : [] };
    }
    if (!object(value) || !object(value.sources) || ![1, 2].includes(value.schemaVersion)) return { state: "unsupported", reasons: ["Unknown source registry format."] };
    if (value.schemaVersion === 1) {
      if (value.deletedSources || value.approvals || value.unresolvedIdentities
        || Object.values(value.sources).some(record => !object(record) || !/^[a-f0-9]{64}$/.test(record.sourceSha256 ?? ""))) {
        return { state: "unsupported", reasons: ["This historical schema-1 registry lacks a supported source fingerprint or contains unknown identity records. Preserve it for a verified adapter."] };
      }
      return { state: "upgrade_available", reasons: ["Source registry schema 1 requires an upgrade."] };
    }
    const records = [...Object.values(value.sources), ...Object.values(value.deletedSources ?? {}).map((item: any) => item?.record)];
    const legacy = records.some((record: any) => Object.values(record?.versions ?? {}).some((version: any) => object(version?.domains) && "summary" in version.domains));
    if (legacy) return { state: "upgrade_available", reasons: ["Source registry uses the retired four-domain format."] };
    await readSourceRegistry(root); // Existing validation remains authoritative.
    const capabilities = await optionalJson(path.join(root, ".editorlm/state/capabilities.json"));
    if (capabilities?.enabled?.["editorlm.core"]) {
      try { await validateCoreSkillDeclaration((capabilities.enabled["editorlm.core"].skills ?? []).map((skill: any) => skill.name)); }
      catch (error) {
        if ((error as Error).message !== "capability_skill_declaration_mismatch") throw error;
        return { state: "upgrade_available", reasons: ["Managed capabilities require a coordinated upgrade."] };
      }
      const manifest = await optionalJson(path.join(root, ".editorlm/state/managed-skill-stubs.json"));
      if (manifest && (manifest.schemaVersion !== 2 || manifest.envelopeFormatVersion !== "4")) return { state: "upgrade_available", reasons: ["Managed skill envelopes require an upgrade."] };
    }
    if (await exists(path.join(root, ".editorlm/index.sqlite"))) {
      const index = new DatabaseSync(sqliteFilePath(path.join(root, ".editorlm/index.sqlite")), { readOnly: true });
      try {
        const version = Number(index.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value);
        if (version !== embeddingIndexSchemaVersion) return { state: [5, 6, 7].includes(version) ? "upgrade_available" : "unsupported", reasons: [`Embedding index schema ${version} requires compatibility review.`] };
      } finally { index.close(); }
    }
    return { state: "current", reasons: [] };
  } catch (error) {
    // Only proven malformed data is an unsupported format. Access/locking and
    // unexpected runtime failures retain their original error for callers.
    const sqlite = error as { code?: string; errcode?: number; message?: string };
    if (error instanceof SyntaxError || error instanceof RegistryError
      || sqlite.code === "ERR_SQLITE_ERROR" && ([11, 26].includes((sqlite.errcode ?? 0) & 255)
        || sqlite.errcode === 1 && /no such (table|column)/.test(sqlite.message ?? ""))) {
      return { state: "unsupported", reasons: [(error as Error).message] };
    }
    throw error;
  }
}
