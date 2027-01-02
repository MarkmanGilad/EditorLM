import * as fs from "node:fs/promises";

export async function atomicWrite(target: string, content: string, stillCurrent?: () => boolean | Promise<boolean>): Promise<void> {
  const temporary = `${target}.${process.pid}.tmp`;
  if (stillCurrent) {
    // A dialog can be replaced or change owners during the asynchronous write.
    // Commit a guarded write only by rename and only if its owner is still current.
    try {
      await fs.writeFile(temporary, content, "utf8");
      const allowed = stillCurrent();
      if ((typeof allowed === "boolean" ? allowed : await allowed) !== true) throw new Error("stale_write");
      await fs.rename(temporary, target);
    } catch (error) {
      await fs.unlink(temporary).catch(() => {});
      throw error;
    }
    return;
  }
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, target).catch(async () => {
    await fs.copyFile(temporary, target);
    await fs.unlink(temporary).catch(() => {});
  });
}
