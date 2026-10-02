import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";

// Temporary upstream workaround: https://github.com/openai/codex/issues/49975
// Remove after verifying OpenAI's fix. Never broaden this version/build allowlist.
export const codexQueuePatchVersion = "26.930.21537";
export interface CodexPatchFile {
  relativePath: string; originalSha256: string; patchedSha256: string;
  before: string; after: string;
}
const releaseHandler = '"queued-follow-up-send-lock-release":async({conversationId:e,messageId:r,lockId:n,sent:o})=>{this.queuedFollowUpSendLocks.release({conversationId:e,messageId:r,lockId:n,sent:o})';
const recoveryAnchor = "if(!d()||r==null||!t.tryAcquireStartTurn(e)";
const recovery = "if(r?.submission!=null&&this.options.getStreamRole(e)?.role===`owner`&&this.options.wasMessageAccepted(e,r.submissionOptions?.clientUserMessageId??r.id)){let id=r.id;await this.#_(e,e=>e.filter(x=>x.id!==id),u);this.#d(e,id);this.rerun.add(e);return}";
export const codexQueuePatchFiles: readonly CodexPatchFile[] = [
  { relativePath: "out/extension.js",
    originalSha256: "241516830f7a2fa29ae50c7f5a3a4011f4964697f8d883631ab69ef40f683bab",
    patchedSha256: "29ef7a7b720fda2c37a3f2f75ef6ab2b1aef99bc75430a63bd9a6354065600f9",
    before: releaseHandler + "}", after: releaseHandler + ";return{success:!0}}" },
  { relativePath: "webview/assets/app-initial-3a8f7fe2e714.js",
    originalSha256: "80719bd99e56ddba2e832a53feb86292598078be9913ce344a592adc408ba135",
    patchedSha256: "fce5dd474bdefb6fa156fa5bfb5daf975551255a26fb8477a62db0e2aca744f9",
    before: recoveryAnchor, after: recovery + recoveryAnchor },
];
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Full-build hashes prevent matching a similar-looking untested vendor bundle. */
export function planCodexPatchFile(bytes: Buffer, patch: CodexPatchFile): Buffer | undefined {
  const hash = digest(bytes);
  if (hash === patch.patchedSha256) return undefined;
  if (hash !== patch.originalSha256) throw Error("codex_patch_unknown_build");
  const text = bytes.toString("utf8");
  if (text.split(patch.before).length !== 2) throw Error("codex_patch_anchor_mismatch");
  const next = Buffer.from(text.replace(patch.before, patch.after), "utf8");
  if (digest(next) !== patch.patchedSha256) throw Error("codex_patch_output_mismatch");
  return next;
}

export type CodexQueuePatchResult = "skipped" | "busy" | "already-applied" | "applied";
export async function applyCodexQueuePatch(extensionRoot: string, version: string, platform = process.platform): Promise<CodexQueuePatchResult> {
  // A new version is deliberately not patched, even if it contains similar code.
  if (platform !== "win32" || version !== codexQueuePatchVersion) return "skipped";
  const manifest = JSON.parse(await fs.readFile(path.join(extensionRoot, "package.json"), "utf8")) as { name?: string; publisher?: string; version?: string };
  if (manifest.publisher !== "openai" || manifest.name !== "chatgpt" || manifest.version !== codexQueuePatchVersion) return "skipped";
  const root = await fs.realpath(extensionRoot);
  const lockPath = path.join(root, ".editorlm-codex-queue-patch.lock");
  let lock;
  try { lock = await fs.open(lockPath, "wx"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return "busy"; throw error; }
  const staged: Array<{ file: string; temp: string; original: Buffer; next: Buffer }> = [];
  const changed: typeof staged = [];
  try {
    // Validate both files before touching either; partial known prior patches are OK.
    for (const patch of codexQueuePatchFiles) {
      const file = path.join(root, patch.relativePath);
      if ((await fs.lstat(file)).isSymbolicLink() || await fs.realpath(file) !== file) throw Error("codex_patch_path_mismatch");
      const original = await fs.readFile(file);
      const next = planCodexPatchFile(original, patch);
      if (next) staged.push({ file, temp: `${file}.editorlm-${randomUUID()}.tmp`, original, next });
    }
    if (!staged.length) return "already-applied";
    for (const item of staged) await fs.writeFile(item.temp, item.next, { flag: "wx", mode: (await fs.stat(item.file)).mode });
    for (const item of staged) {
      if (!item.original.equals(await fs.readFile(item.file))) throw Error("codex_patch_concurrent_change");
      await fs.rename(item.temp, item.file);
      changed.push(item);
    }
    return "applied";
  } catch (error) {
    // Roll back only our own bytes; never overwrite an intervening vendor update.
    for (const item of changed.reverse()) {
      if (item.next.equals(await fs.readFile(item.file))) await fs.writeFile(item.file, item.original);
    }
    throw error;
  } finally {
    for (const item of staged) await fs.rm(item.temp, { force: true });
    await lock.close();
    await fs.rm(lockPath, { force: true });
  }
}
