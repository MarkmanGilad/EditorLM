import { cacheRelease } from "../capabilities/state.js";
import { atomicMigrationWrite } from "./projectMigrationTransaction.js";
import * as path from "node:path";
import { readProjectCapabilities, writeProjectCapabilities } from "../capabilities/projectState.js";
import { stageCapabilityRelease } from "../capabilities/download.js";
import { validateCoreSkillDeclaration } from "./coreSkillDeclaration.js";
import { refreshManagedProjectAssets, refreshManagedTools } from "./projectAssets.js";
import { readProjectLayoutVersion } from "../core/projectLayout.js";
import type { CapabilityGatewayClient } from "../gateway/capabilityGatewayClient.js";

/** Authenticated metadata and verified assets are prepared only inside the upgrade transaction. */
export async function prepareMigrationShell(stage: string, gateway: Pick<CapabilityGatewayClient, "resolve" | "authorize" | "asset">, cacheRoot: string): Promise<void> {
  const capabilities = await readProjectCapabilities(stage);
  const requested = Object.entries(capabilities.enabled).map(([id, release]) => ({ id, ...(id === "editorlm.core" ? {} : { version: release.version }) }));
  const plan = await gateway.resolve(requested);
  await gateway.authorize(plan.releases);
  for (const release of plan.releases) {
    const installed = capabilities.enabled[release.id];
    if (!installed) throw new Error("Upgrade requires an additional capability. Keep the current project and resolve capability compatibility first.");
    if (release.id !== "editorlm.core" && installed.version !== release.version) throw new Error("Upgrade cannot change installed runtimes.");
    if (release.id === "editorlm.core") {
      if (release.components.some(component => component.type !== "managed-skills" && component.type !== "managed-data")) throw new Error("Core upgrade requires unsupported external installation effects.");
      const downloaded = await stageCapabilityRelease(path.join(cacheRoot, "staging"), release, asset => gateway.asset(release, asset));
      await cacheRelease(cacheRoot, release, downloaded);
      const envelope = plan.envelopes?.[plan.releases.indexOf(release)];
      if (!envelope) throw new Error("Verified capability envelope missing.");
      await atomicMigrationWrite(path.join(cacheRoot, "envelopes", `${release.id}@${release.version}.json`), JSON.stringify(envelope));
      const skills = release.components.flatMap(component => component.type === "managed-skills" ? component.config?.skills ?? [] : []);
      await validateCoreSkillDeclaration(skills.map(skill => skill.name));
      capabilities.enabled[release.id] = { ...installed, version: release.version, skills };
    }
  }
  await writeProjectCapabilities(stage, capabilities);
  const layout = await readProjectLayoutVersion(stage);
  await refreshManagedProjectAssets(stage, layout, { archiveLegacyRouter: true });
  await refreshManagedTools(stage);
}
