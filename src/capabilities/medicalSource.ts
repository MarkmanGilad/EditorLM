import * as fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { readManagedSourceIdentities, type SourceRegistrationOptions } from "./managedSourceIdentities.js";
import { readProjectCapabilitiesOptional, medicalCapabilityId } from "./projectState.js";
import { safeAssetTarget } from "./ownedAssets.js";
import { requireContract } from "./contracts.js";
import { processBasicTextSource } from "../sources/basicProcessing.js";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Publish the installed, authenticated schedule as a normal source. Never replace
 * source bytes, process source content, or call an embedding provider here. */
export async function registerMedicalSource(project: string, options: SourceRegistrationOptions): Promise<string | undefined> {
  if (!(await readProjectCapabilitiesOptional(project))?.enabled[medicalCapabilityId]) return;
  const [identity] = await readManagedSourceIdentities(project, options);
  requireContract(identity, "medical_source_identity_unavailable");
  const installed = await safeAssetTarget(project, ".editorlm/law/impairment-schedule/DisabilityStatue.html");
  const bytes = await fs.readFile(installed);
  requireContract(digest(bytes) === identity.sha256, "medical_source_integrity_invalid");
  // Retain an older edition or user file at the conventional path. A stable
  // digest-qualified name lets later openings find the same current edition.
  for (const relative of ["sources/regulations/DisabilityStatue.html", `sources/regulations/DisabilityStatue-${identity.sha256}.html`]) {
    const target = await safeAssetTarget(project, relative);
    let current = await fs.readFile(target).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    if (!current) {
      const temporary = join(dirname(target), `.editorlm-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, bytes, { flag: "wx" });
        // Atomic, exclusive publication: concurrent startup/setup must never
        // replace a source, and the watcher must see only complete bytes.
        try { await fs.link(temporary, target); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      } finally { await fs.rm(temporary, { force: true }); }
      await safeAssetTarget(project, relative);
      current = await fs.readFile(target);
    }
    if (digest(current) !== identity.sha256) continue;
    const result = await processBasicTextSource(project, relative, options);
    if (result.outcome === "deferred") throw new Error("source_registration_deferred");
    requireContract(result.outcome === "processed" && !result.refreshError, "medical_source_registration_failed");
    return relative;
  }
  throw new Error("medical_source_collision");
}
