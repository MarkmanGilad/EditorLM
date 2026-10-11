import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { IdleWorkState } from "../core/cloudIdleSession.js";
import { listCloudProjects } from "../project/cloudProjects.js";
import { hasExistingEditorLmProject } from "../project/setupFolder.js";
import { projectMigrationReady } from "../project/projectMigrationGate.js";
import { readSourceRegistry, registryRelative } from "./sourceRegistry.js";
import { registeredProcessingRequest } from "./sourceProcessingRequests.js";
import { durableOcrActivity } from "./ocrBackgroundActivity.js";
import { automaticCloudWork } from "../gateway/automaticCloudWork.js";
import type { AutomaticWorkAdmission } from "../core/automaticWorkAdmission.js";

async function identity(file: string): Promise<string | undefined> {
  try {
    const value = await fs.lstat(file);
    if (value.isSymbolicLink()) throw Error("background_path_unknown");
    return [value.dev, value.ino, value.size, value.mtimeMs, value.ctimeMs].join(":");
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

/** Reuse the cloud's physical project inventory so closing a project does not
 * hide a durable OCR job or queued source request. No source contents are read. */
export async function cloudSourceActivity(documents: string, home: string, currentRoot?: string,
  admission: Pick<AutomaticWorkAdmission, "canStart"> = automaticCloudWork): Promise<IdleWorkState> {
  try {
    const canStart = admission.canStart();
    const before = await identity(documents);
    if (!before) return "unknown";
    const libraryOcr = await durableOcrActivity(documents);
    if (libraryOcr !== "idle") return libraryOcr;
    // The library itself is not a supported project. Preserve an accidental
    // shell, but do not infer that its untracked source work has finished.
    if (await hasExistingEditorLmProject(documents)) return "unknown";
    const projects = await listCloudProjects(documents, home, { strict: true });
    if (projects.length > 4096) return "unknown";
    if (currentRoot && (path.dirname(currentRoot) !== documents || !projects.includes(path.basename(currentRoot)))) return "unknown";
    for (const name of projects) {
      const root = path.join(documents, name), registryPath = path.join(root, registryRelative);
      const registryBefore = await identity(registryPath);
      if (await hasExistingEditorLmProject(root)) {
        if (!await projectMigrationReady(root)) return "unknown";
        const registry = await readSourceRegistry(root);
        if (Object.values(registry.sources).some(record => canStart && registeredProcessingRequest(record)
          || Object.values(record.activeOperations ?? {}).some(Boolean))) return "busy";
      }
      const ocr = await durableOcrActivity(root);
      if (ocr !== "idle") return ocr;
      if (await identity(registryPath) !== registryBefore) return "unknown";
    }
    if (admission.canStart() !== canStart || await identity(documents) !== before
      || JSON.stringify(await listCloudProjects(documents, home, { strict: true })) !== JSON.stringify(projects)) return "unknown";
    return "idle";
  } catch { return "unknown"; }
}
