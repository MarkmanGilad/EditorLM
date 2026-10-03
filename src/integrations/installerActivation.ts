import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

export const installerActivationRequestPath = join(tmpdir(), "EditorLM-extension-activation-request.json");

const installerActivationNoncePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface InstallerActivationRequest {
  nonce: string;
  receiptPath: string;
  target?: InstallerActivationTarget;
  statePath?: string;
}

export interface InstallerActivationTarget {
  version: string;
  profileStoragePath: string;
  profileId: string;
}

interface PendingInstallerActivationFile {
  schemaVersion: number;
  nonce: string;
  createdAt: string;
  expectedVersion?: string;
  profileStoragePath?: string;
  profileId?: string;
}

export async function writeInstallerActivationState(request: InstallerActivationRequest, state: "waiting_for_trust" | "activating" | "failed"): Promise<void> {
  if (!request.statePath || !request.target) return;
  // Readers retry a partial write; the nonce and target prevent cross-window claims.
  await writeFile(request.statePath, JSON.stringify({ schemaVersion: 2, nonce: request.nonce,
    ...request.target, state, updatedAt: new Date().toISOString() }), "utf8");
}

export async function writeInstallerActivationReceipt(request: InstallerActivationRequest): Promise<void> {
  await writeFile(request.receiptPath, `${JSON.stringify({
    schemaVersion: request.target ? 2 : 1,
    nonce: request.nonce,
    activated: true,
    ...request.target,
  }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}

export async function readPendingInstallerActivationRequest(
  requestPath = installerActivationRequestPath,
  now = Date.now(),
  target?: InstallerActivationTarget & { hasWorkspace: boolean },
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
    ![1, 2].includes(pending.schemaVersion)
    || !installerActivationNoncePattern.test(pending.nonce)
    || !Number.isFinite(createdAt)
    || createdAt > now + 60_000
    // The installer waits one hour; allow five minutes for launch/extension setup.
    || now - createdAt > 65 * 60_000
  ) {
    throw new Error("EditorLM received an invalid or expired installer activation file.");
  }

  if (pending.schemaVersion === 2) {
    if (!pending.expectedVersion || !pending.profileStoragePath || !win32.isAbsolute(pending.profileStoragePath)
      || !pending.profileId || !/^[a-zA-Z0-9_-]+$/.test(pending.profileId)) {
      throw new Error("EditorLM received an invalid installer activation target.");
    }
    if (!target || target.hasWorkspace || target.version !== pending.expectedVersion || target.profileId !== pending.profileId
      || win32.normalize(target.profileStoragePath).toLowerCase() !== win32.normalize(pending.profileStoragePath).toLowerCase()) return undefined;
  }

  return {
    nonce: pending.nonce,
    receiptPath: join(tmpdir(), `EditorLM-extension-activation-${pending.nonce}.json`),
    ...(pending.schemaVersion === 2 ? {
      target: { version: pending.expectedVersion!, profileStoragePath: pending.profileStoragePath!, profileId: pending.profileId! },
      statePath: join(tmpdir(), `EditorLM-extension-activation-${pending.nonce}.state.json`),
    } : {}),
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
