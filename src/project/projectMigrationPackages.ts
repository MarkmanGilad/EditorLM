import { cacheRelease } from "../capabilities/state.js";
import { compareVersions, type CapabilityRelease } from "../capabilities/contracts.js";
import { isDeepStrictEqual } from "node:util";
import { atomicMigrationWrite } from "./projectMigrationTransaction.js";
import * as path from "node:path";
import { readProjectCapabilities, writeProjectCapabilities } from "../capabilities/projectState.js";
import { stageCapabilityRelease } from "../capabilities/download.js";
import { validateCoreSkillDeclaration } from "./coreSkillDeclaration.js";
import { refreshManagedProjectAssets, refreshManagedTools } from "./projectAssets.js";
import { readProjectLayoutVersion } from "../core/projectLayout.js";
import type { CapabilityGatewayClient } from "../gateway/capabilityGatewayClient.js";

/** Compare signed component contracts, not package version labels. No installer runs here. */
function validateRetainedEffects(previous: CapabilityRelease, next: CapabilityRelease): void {
  const effects = (release: CapabilityRelease) => release.components.filter(component => component.type !== "managed-skills" && component.type !== "managed-data");
  const before = effects(previous), after = effects(next);
  if (!isDeepStrictEqual(before, after)) throw new Error("Upgrade requires changed runtime or source components. Resolve capability compatibility first.");
  for (const component of after) {
    if (component.type === "provider") {
      if (next.id !== `provider.${component.config?.host}`) throw new Error("capability_provider_invalid");
    } else if (component.type === "node-handler") {
      // This verified, cached handler is selected by project version after commit;
      // it is never executed as an installation effect during preparation.
      if (next.id !== "medical.il-disability" || component.config?.handler !== "medical-source-extractor") throw new Error("capability_handler_unsupported");
    } else if (component.type === "project-assets" || component.type === "ocr-language") {
      const oldAsset = previous.assets.find(asset => asset.path === component.config?.asset);
      const newAsset = next.assets.find(asset => asset.path === component.config?.asset);
      if (!oldAsset || !newAsset || !isDeepStrictEqual(oldAsset, newAsset)) throw new Error("Upgrade requires changed source or OCR data. Existing files were preserved.");
    } else throw new Error("capability_handler_unsupported");
  }
}

/** Authenticated metadata and verified assets are prepared only inside the upgrade transaction. */
export async function prepareMigrationShell(stage: string, gateway: Pick<CapabilityGatewayClient, "resolve" | "authorize" | "asset">, cacheRoot: string): Promise<void> {
  const capabilities = await readProjectCapabilities(stage);
  const ids = Object.keys(capabilities.enabled);
  // Exact old metadata proves that retaining provider/OCR/source effects is safe.
  const previous = ids.some(id => id !== "editorlm.core")
    ? await gateway.resolve(ids.map(id => ({ id, version: capabilities.enabled[id].version }))) : undefined;
  if (previous && (previous.releases.length !== ids.length || previous.releases.some(release => capabilities.enabled[release.id]?.version !== release.version)))
    throw new Error("capability_resolution_mismatch");
  // Resolve the whole selected set together: provider/expertise packages pin core exactly.
  const plan = await gateway.resolve(ids.map(id => ({ id })));
  if (plan.releases.length !== ids.length || new Set(plan.releases.map(release => release.id)).size !== ids.length)
    throw new Error("capability_resolution_mismatch");
  for (const release of plan.releases) {
    const installed = capabilities.enabled[release.id];
    if (!installed) throw new Error("Upgrade requires an additional capability. Keep the current project and resolve capability compatibility first.");
    if (compareVersions(release.version, installed.version) < 0) throw new Error("Upgrade cannot downgrade installed capabilities.");
    if (release.id === "editorlm.core") {
      if (release.components.some(component => component.type !== "managed-skills" && component.type !== "managed-data")) throw new Error("Core upgrade requires unsupported external installation effects.");
      await validateCoreSkillDeclaration(release.components.flatMap(component => component.type === "managed-skills" ? component.config?.skills?.map(skill => skill.name) ?? [] : []));
    } else {
      const old = previous?.releases.find(candidate => candidate.id === release.id);
      if (!old) throw new Error("capability_resolution_mismatch");
      validateRetainedEffects(old, release);
      for (const component of release.components) if (component.type === "provider" && !capabilities.hosts.includes(component.config!.host!)) throw new Error("capability_provider_invalid");
    }
  }
  await gateway.authorize(plan.releases);
  for (const [index, release] of plan.releases.entries()) {
    const envelope = plan.envelopes?.[index];
    if (!envelope) throw new Error("Verified capability envelope missing.");
    const downloaded = await stageCapabilityRelease(path.join(cacheRoot, "staging"), release, asset => gateway.asset(release, asset));
    await cacheRelease(cacheRoot, release, downloaded);
    await atomicMigrationWrite(path.join(cacheRoot, "envelopes", `${release.id}@${release.version}.json`), JSON.stringify(envelope));
    const skills = release.components.flatMap(component => component.type === "managed-skills" ? component.config?.skills ?? [] : []);
    capabilities.enabled[release.id] = { ...capabilities.enabled[release.id], version: release.version, skills };
  }
  await writeProjectCapabilities(stage, capabilities);
  const layout = await readProjectLayoutVersion(stage);
  await refreshManagedProjectAssets(stage, layout, { archiveLegacyRouter: true });
  await refreshManagedTools(stage);
}
