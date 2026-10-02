import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

/** Durable staged write; never fall back to truncating/copying the live file.
 * Windows readers/scanners may briefly deny replacement while holding a handle. */
export async function atomicReplace(target: string, content: string | Buffer): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(content, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, target); return; }
      catch (error) {
        if (process.platform !== "win32" || attempt >= 20 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await delay(25 * Math.min(attempt + 1, 4));
      }
    }
  } finally { await rm(temporary, { force: true }); }
}
