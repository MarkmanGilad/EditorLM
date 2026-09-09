import * as fs from "node:fs/promises";
import * as path from "node:path";
import { markdownLinks } from "../shared/markdownReferences.js";
import { atomicWrite } from "../shared/atomicWrite.js";

export const MEDICAL_EVIDENCE_INDEX = "work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md";
export const LEGACY_MEDICAL_EVIDENCE_INDEX = ".editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md";

async function safePath(root: string, relative: string): Promise<string> {
  const target = path.resolve(root, relative);
  const base = path.resolve(root);
  if (!target.startsWith(base + path.sep)) throw new Error("Medical migration path escapes project.");
  let current = base;
  for (const part of path.relative(base, target).split(path.sep)) {
    current = path.join(current, part);
    try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("Medical migration does not follow symbolic links."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return target;
}

function retarget(text: string, from: string, to: string, moved: boolean): string {
  const replacements: Array<{ offset: number; before: string; after: string }> = [];
  for (const link of markdownLinks(text)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(link.target) || link.target.startsWith("#")) continue;
    const [encoded, fragment] = link.target.split("#");
    let decoded: string;
    try { decoded = decodeURIComponent(encoded!); } catch { continue; }
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), decoded));
    if (!moved && resolved !== LEGACY_MEDICAL_EVIDENCE_INDEX) continue;
    const destination = resolved === LEGACY_MEDICAL_EVIDENCE_INDEX ? MEDICAL_EVIDENCE_INDEX : resolved;
    const relative = path.posix.relative(path.posix.dirname(to), destination);
    const after = relative.split("/").map(encodeURIComponent).join("/") + (fragment === undefined ? "" : "#" + fragment);
    const offset = text.indexOf(link.target, link.offset);
    if (offset >= 0 && !replacements.some(r => r.offset === offset)) replacements.push({ offset, before: link.target, after });
  }
  for (const r of replacements.sort((a, b) => b.offset - a.offset)) text = text.slice(0, r.offset) + r.after + text.slice(r.offset + r.before.length);
  return text;
}

async function updateLinks(root: string, directory: string): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { await updateLinks(root, file); continue; }
      if (!/\.md$/i.test(entry.name)) continue;
      const relative = path.relative(root, file).split(path.sep).join("/");
      const before = await fs.readFile(file, "utf8");
      const after = retarget(before, relative, relative, false);
      if (before !== after) {
        if (await fs.readFile(file, "utf8") !== before) throw new Error("Medical document changed during migration; retry.");
        await atomicWrite(file, after);
      }
    }
  }

/** Runs on managed refresh; never selects between divergent user documents. */
export async function migrateMedicalEvidence(root: string): Promise<"absent" | "current" | "migrated" | "conflict"> {
  const legacy = await safePath(root, LEGACY_MEDICAL_EVIDENCE_INDEX);
  let original: string;
  try { original = await fs.readFile(legacy, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try { await fs.access(await safePath(root, MEDICAL_EVIDENCE_INDEX)); }
      catch (missing) { if ((missing as NodeJS.ErrnoException).code === "ENOENT") return "absent"; throw missing; }
      await updateLinks(root, await safePath(root, "work"));
      return "current";
    } throw error; }
  const target = await safePath(root, MEDICAL_EVIDENCE_INDEX);
  const converted = retarget(original, LEGACY_MEDICAL_EVIDENCE_INDEX, MEDICAL_EVIDENCE_INDEX, true);
  const backup = await safePath(root, LEGACY_MEDICAL_EVIDENCE_INDEX + ".legacy");
  try { if (await fs.readFile(backup, "utf8") !== original) return "conflict"; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  try { if (await fs.readFile(target, "utf8") !== converted) return "conflict"; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, converted, { encoding: "utf8", flag: "wx" });
  }
  await updateLinks(root, await safePath(root, "work"));
  if (await fs.readFile(legacy, "utf8") !== original) throw new Error("Legacy medical index changed during migration; retry.");
  try { await fs.writeFile(backup, original, { encoding: "utf8", flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  if (await fs.readFile(target, "utf8") !== converted) throw new Error("Visible medical index changed during migration; preserved legacy copy for review.");
  await fs.unlink(legacy);
  return "migrated";
}
