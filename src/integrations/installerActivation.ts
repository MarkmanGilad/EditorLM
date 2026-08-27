import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const installerActivationRequestPath = join(tmpdir(), "EditorLM-extension-activation-request.json");

const installerActivationNoncePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface InstallerActivationRequest {
  nonce: string;
  receiptPath: string;
}

interface PendingInstallerActivationFile {
  schemaVersion: number;
  nonce: string;
  createdAt: string;
}

export async function writeInstallerActivationReceipt(request: InstallerActivationRequest): Promise<void> {
  await writeFile(request.receiptPath, `${JSON.stringify({
    schemaVersion: 1,
    nonce: request.nonce,
    activated: true,
  }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}

export async function readPendingInstallerActivationRequest(
  requestPath = installerActivationRequestPath,
  now = Date.now(),
): Promise<InstallerActivationRequest | undefined> {
  let raw: string;
  try {
    raw = await readFile(requestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  const pending = JSON.parse(raw) as PendingInstallerActivationFile;
  const createdAt = Date.parse(pending.createdAt);
  if (
    pending.schemaVersion !== 1
    || !installerActivationNoncePattern.test(pending.nonce)
    || !Number.isFinite(createdAt)
    || createdAt > now + 60_000
    || now - createdAt > 10 * 60_000
  ) {
    throw new Error("EditorLM received an invalid or expired installer activation file.");
  }

  return {
    nonce: pending.nonce,
    receiptPath: join(tmpdir(), `EditorLM-extension-activation-${pending.nonce}.json`),
  };
}

export async function removePendingInstallerActivationRequest(
  requestPath = installerActivationRequestPath,
): Promise<void> {
  try {
    await unlink(requestPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
