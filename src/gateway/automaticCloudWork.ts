import { FundingWorkAdmission, StorageWorkAdmission, type AutomaticWorkAdmission } from "../core/automaticWorkAdmission.js";
import { createReader } from "./cloudFundingReader.js";
import { cloudStorageState } from "./cloudStorage.js";
import { serviceDeployment } from "./serviceDeployment.js";

let acquire: (() => (() => void) | undefined) | undefined;
let selected: AutomaticWorkAdmission | undefined;
function admission(): AutomaticWorkAdmission {
  if (selected) return selected;
  const target = serviceDeployment();
  // Preserve the historical edition; only the isolated credit environment has
  // this protected root grant and native save/stop handshake.
  if (target.name !== "credits-new-azure") return selected = { canStart: () => true, begin: () => () => {} };
  return selected = new StorageWorkAdmission(new FundingWorkAdmission(createReader(target.id), () => acquire?.()),
    cloudStorageState);
}
export const automaticCloudWork: AutomaticWorkAdmission = {
  canStart: () => admission().canStart(),
  begin: () => admission().begin(),
  beginRecovery: () => admission().beginRecovery?.(),
};

/** Installed by the native editor session; absence never permits new cloud
 * work. Registration is process-local and cannot be set by a project file. */
export function registerAutomaticWorkFence(next: () => (() => void) | undefined): { dispose(): void } {
  if (acquire) throw Error("automatic_work_fence_already_registered");
  acquire = next;
  return { dispose() { if (acquire === next) acquire = undefined; } };
}
