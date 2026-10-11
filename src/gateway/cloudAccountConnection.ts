import { lstat, readFile } from "node:fs/promises";
import { boundedJson, transportOptions } from "./transportPolicy.js";
import { serviceDeployment } from "./serviceDeployment.js";

export interface CloudAccountBinding { userId: string; key: string; deploymentId?: string }

export function parseCloudAccountBinding(value: unknown): CloudAccountBinding {
  const binding = value as Partial<CloudAccountBinding> | null;
  if (!binding || typeof binding.userId !== "string"
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(binding.userId)
    || typeof binding.key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(binding.key)
    || binding.deploymentId !== undefined && (typeof binding.deploymentId !== "string" || binding.deploymentId.length > 400)) {
    throw Error("editorlm_cloud_binding_invalid");
  }
  return { userId: binding.userId, key: binding.key, ...(binding.deploymentId === undefined ? {} : { deploymentId: binding.deploymentId }) };
}

function requireBindingTarget(binding: CloudAccountBinding): void {
  if (binding.deploymentId !== serviceDeployment().id) throw Error("editorlm_cloud_binding_invalid");
}

export async function readCloudAccountBinding(): Promise<CloudAccountBinding | undefined> {
  if (process.platform !== "linux") return;
  const file = "/etc/editorlm/account-bridge.json";
  let stat;
  try { stat = await lstat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  // Operator-owned, group-readable by this one isolated workspace user only.
  if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o027) !== 0 || stat.size > 1024) {
    throw Error("editorlm_cloud_binding_invalid");
  }
  const binding = parseCloudAccountBinding(JSON.parse(await readFile(file, "utf8")));
  requireBindingTarget(binding);
  return binding;
}

export async function redeemCloudAccount(binding: CloudAccountBinding, send: typeof fetch = fetch): Promise<unknown | undefined> {
  requireBindingTarget(binding);
  const response = await send(serviceDeployment().origins["account-web"] + "/api/cloud/account/redeem", {
    ...transportOptions(30_000), method: "POST", credentials: "omit", redirect: "error",
    headers: { Authorization: `Bearer ${binding.key}` },
  });
  if (response.status === 202) { await response.body?.cancel(); return; }
  if (!response.ok) { await response.body?.cancel(); throw Error("editorlm_cloud_connection_unavailable"); }
  const session = await boundedJson(response, 65536) as { userId?: unknown } | null;
  if (!session || session.userId !== binding.userId) throw Error("editorlm_cloud_account_mismatch");
  return session;
}
