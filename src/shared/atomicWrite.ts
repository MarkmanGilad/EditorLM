import * as fs from "node:fs/promises";

export async function atomicWrite(target: string, content: string): Promise<void> {
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, target).catch(async () => {
    await fs.copyFile(temporary, target);
    await fs.unlink(temporary).catch(() => {});
  });
}
