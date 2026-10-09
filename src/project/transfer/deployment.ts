/** Deployment routing is root-owned cloud configuration, never project settings. */
import { lstatSync, readFileSync } from "node:fs";

export function transferDeployment(): { origin: string; apiPrefix: string } | undefined {
  if (process.platform !== "linux") return undefined;
  const file = "/etc/editorlm/deployment.json";
  let stat;
  try { stat = lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  for (const name of ["/etc", "/etc/editorlm", file]) {
    const item = lstatSync(name);
    if (item.isSymbolicLink() || item.uid !== 0 || (item.mode & 0o022) !== 0) throw Error("transfer_deployment_invalid");
  }
  if (!stat.isFile() || stat.size > 1024) throw Error("transfer_deployment_invalid");
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 ||
      (value as { target?: unknown }).target !== "dedicated-test") throw Error("transfer_deployment_invalid");
  return { origin: "https://test-cloud.editorlm.com", apiPrefix: "/api/editorlm/transfers" };
}
