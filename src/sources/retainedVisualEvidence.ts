import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { existingProjectPath } from "../shared/projectPaths.js";
import { docxMappingEvidence, validDocxMapping } from "../shared/visualSourceContract.js";

/** Linked-image decisions retain their inspected pixels/page rendering separately
 * from alt text. Missing evidence invalidates verification, not usable text. */
export async function validateLinkedImageEvidence(root: string, record: Record<string, any>, domainId: string): Promise<void> {
  const candidates = (record.lastProcessed?.derivatives ?? []).filter((item: any) => item.sourceSha256 === record.sourceSha256 && item.imageDomainIds?.includes(domainId));
  const evidence = candidates.at(-1);
  if (!evidence || typeof evidence.path !== "string" || !evidence.path.startsWith(".editorlm/processed/")
    || evidence.path.includes("\\") || evidence.path.split("/").some((part: string) => !part || part === "." || part === "..")
    || !/^[a-f0-9]{64}$/.test(evidence.sha256)) throw new Error("Retained linked-image evidence is unavailable.");
  const file = await existingProjectPath(root, evidence.path);
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > 25000000 || createHash("sha256").update(await fs.readFile(file)).digest("hex") !== evidence.sha256) throw new Error("Retained linked-image evidence changed.");
}

/** Committed evidence is independent of the environment used for a new render.
 * Validate only after the enclosing canonical map and source version are checked. */
export async function validateRetainedVisualEvidence(root: string, mapping: any, item: any, sourceSha256: string) {
  if (!validDocxMapping(mapping, item, sourceSha256)) throw new Error("Invalid retained visual mapping.");
  let manifest: any;
  for (const [relative, expected] of docxMappingEvidence(mapping)) {
    const file = await existingProjectPath(root, relative);
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 128_000_000) throw new Error("Invalid retained evidence file.");
    const bytes = await fs.readFile(file);
    if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error("Retained visual evidence changed.");
    if (relative === mapping.manifestPath) manifest = JSON.parse(bytes.toString("utf8"));
  }
  if (mapping.method === "agent_visual") {
    if (manifest?.identity?.kind !== (item.unitKind === "xlsx-element" ? "calc-pdf" : "writer-pdf")
      || manifest.identity.sourceSha256 !== sourceSha256 || manifest.sourceSha256 !== sourceSha256
      || manifest.derivativeId !== mapping.derivativeId || manifest.pdfSha256 !== mapping.derivativeSha256
      || !Array.isArray(manifest.pages) || mapping.pageEnd > manifest.pages.length
      || !manifest.pages.every((page: any, index: number) => page?.page === index + 1)) {
      throw new Error("Retained visual manifest does not match its source or page range.");
    }
  }
  return { mapping, manifest };
}
