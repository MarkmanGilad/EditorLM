import { createStorageReader } from "./cloudStorageReader.js";
import { serviceDeployment } from "./serviceDeployment.js";

export interface CloudStorageState { state: string; usedBytes?: string; quotaBytes?: string; warningScope?: string;
  warningPolicy?: {revision:number;firstPercent:number;finalPercent:number} }
let read: (() => CloudStorageState) | undefined;

/** Shared by the extension and its MCP process. Reads protected machine
 * metadata only; it does not depend on an editor window or project setting. */
export function cloudStorageState(): CloudStorageState {
  try {
    if (!read) {
      const target = serviceDeployment();
      // This is the Azure workspace disk quota, not the user's desktop disk.
      read = process.platform === "linux" && target.name === "credits-new-azure"
        ? createStorageReader(target.id!) : () => ({ state: "available" });
    }
    return read();
  } catch { return { state: "unknown" }; }
}
