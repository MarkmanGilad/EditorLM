import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const installerActivationPath = "/installer-ready";

const installerActivationNoncePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface InstallerActivationRequest {
  nonce: string;
  receiptPath: string;
}

export function resolveInstallerActivationRequest(pathname: string, query: string): InstallerActivationRequest | undefined {
  if (pathname !== installerActivationPath) return undefined;
  const nonce = new URLSearchParams(query).get("nonce");
  if (!nonce || !installerActivationNoncePattern.test(nonce)) {
    throw new Error("EditorLM received an invalid installer activation request.");
  }
  return {
    nonce,
    receiptPath: join(tmpdir(), `EditorLM-extension-activation-${nonce}.json`),
  };
}

export async function writeInstallerActivationReceipt(request: InstallerActivationRequest): Promise<void> {
  await writeFile(request.receiptPath, `${JSON.stringify({
    schemaVersion: 1,
    nonce: request.nonce,
    activated: true,
  }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}
