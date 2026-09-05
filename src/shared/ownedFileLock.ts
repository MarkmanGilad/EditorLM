import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

interface Owner { pid: number; operation: string; createdAt: string }

function live(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

const OWNER_PUBLICATION_GRACE_MS = 2_000;

async function acquireRecoveryGuard(path: string, owner: Owner): Promise<fs.FileHandle> {
  try {
    const handle = await fs.open(path, "wx", 0o600);
    await handle.writeFile(JSON.stringify(owner));
    return handle;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const raw = await fs.readFile(path, "utf8").catch(() => "");
  let existing: Partial<Owner> = {};
  try { existing = JSON.parse(raw); } catch { /* interrupted guard publication */ }
  const age = Date.now() - (await fs.stat(path)).mtimeMs;
  if (live(Number(existing.pid)) || (!Number.isSafeInteger(existing.pid) && age < OWNER_PUBLICATION_GRACE_MS)) {
    throw Error("editorlm_registration_busy");
  }
  const stale = `${path}.stale-${randomUUID()}`;
  try { await fs.rename(path, stale); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return acquireRecoveryGuard(path, owner);
    throw error;
  }
  await fs.rm(stale, { force: true });
  return acquireRecoveryGuard(path, owner);
}

/** Diagnostic lock with serialized dead/ownerless recovery; live locks are never stolen. */
export async function acquireOwnedFileLock(path: string, operation: string): Promise<{ release(): Promise<void> }> {
  const owner: Owner = { pid: process.pid, operation, createdAt: new Date().toISOString() };
  try {
    const handle = await fs.open(path, "wx", 0o600);
    await handle.writeFile(JSON.stringify(owner));
    return { release: async () => { await handle.close(); await fs.unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; }); } };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const recoveryPath = `${path}.recovery`;
  const guard = await acquireRecoveryGuard(recoveryPath, owner);
  try {
    const raw = await fs.readFile(path, "utf8").catch(() => "");
    let existing: Partial<Owner> = {};
    try { existing = JSON.parse(raw); } catch { /* ownerless interrupted publication */ }
    if (live(Number(existing.pid))) throw Error("editorlm_registration_busy");
    const age = Date.now() - (await fs.stat(path)).mtimeMs;
    if (!Number.isSafeInteger(existing.pid) && age < OWNER_PUBLICATION_GRACE_MS) throw Error("editorlm_registration_busy");
    if (await fs.readFile(path, "utf8").catch(() => "") !== raw) throw Error("editorlm_registration_busy");
    await fs.unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
  } finally { await guard.close(); await fs.unlink(recoveryPath).catch(() => {}); }
  return acquireOwnedFileLock(path, operation);
}
