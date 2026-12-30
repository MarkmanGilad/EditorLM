import * as fs from "node:fs/promises";
import * as path from "node:path";
import { nestedProjectFolder } from "../shared/projectBoundary.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import type { ProjectLayoutVersion } from "../core/projectLayout.js";

/** Project-relative physical names, suitable for native file tools on all three platforms. */
export async function listWorkDocuments(root: string, layout: ProjectLayoutVersion): Promise<string[]> {
  const base = await fs.realpath(root);
  const files: string[] = [];
  async function visit(relative: string): Promise<void> {
    const directory = path.join(base, relative);
    try {
      if (await fs.realpath(directory) !== directory) return;
      const entries = await fs.readdir(directory, { withFileTypes: true });
      if (await nestedProjectFolder(directory, entries)) return;
      for (const entry of entries) {
        const name = entry.name;
        if (name.startsWith("~$") || [".git", ".gitkeep", ".DS_Store", "Thumbs.db"].includes(name)) continue;
        const child = relative + "/" + name;
        if (entry.isDirectory()) {
          if (/^\.editorlm[ .]*$/i.test(name)) continue;
          await visit(child);
        } else if (entry.isFile()) files.push(child);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  await visit(layout === 2 ? "work" : "draft");
  return files.sort();
}

export async function refreshWorkDocumentRegister(root: string, layout: ProjectLayoutVersion): Promise<void> {
  const documents = await listWorkDocuments(root, layout);
  const target = path.join(root, ".editorlm", "state", "work-documents.json");
  const content = JSON.stringify({ documents }, null, 2) + "\n";
  const previous = await fs.readFile(target, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
    return undefined;
  });
  if (previous !== content) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await atomicReplace(target, content);
  }
}
