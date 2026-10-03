import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

// Temporary upstream workaround: https://github.com/openai/codex/issues/49975
// Owner-approved scope: every 26.930 sub-version, while the required code structure remains compatible.
export const codexQueuePatchVersionFamily = "26.930";
export interface CodexPatchPattern {
  before: string; after: string; required: readonly string[];
}
const releaseHandler = '"queued-follow-up-send-lock-release":async({conversationId:e,messageId:r,lockId:n,sent:o})=>{this.queuedFollowUpSendLocks.release({conversationId:e,messageId:r,lockId:n,sent:o})';
const recoveryAnchor = "if(!d()||r==null||!t.tryAcquireStartTurn(e)";
const recovery = "if(r?.submission!=null&&this.options.getStreamRole(e)?.role===`owner`&&this.options.wasMessageAccepted(e,r.submissionOptions?.clientUserMessageId??r.id)){let id=r.id;await this.#_(e,e=>e.filter(x=>x.id!==id),u);this.#d(e,id);this.rerun.add(e);return}";
export const codexQueuePatchPatterns: Readonly<Record<"release" | "recovery", CodexPatchPattern>> = {
  release: { before: releaseHandler + "}", after: releaseHandler + ";return{success:!0}}", required: [] },
  recovery: { before: recoveryAnchor, after: recovery + recoveryAnchor, required: [
    "async#u(e,t,n){let r,i=!1,a=null,o=!1,s=!1,c=n?.operation??t,l,u=this.#l(e),d=",
    "#d(e,t){this.accepted.get(e)?.get(t)?.result.resolve({status:`queued`,messageId:t}),this.#f(e,t)}",
    "async#_(e,t,n,r=!0,i=[]){if(this.disposed)return Promise.reject(Error(`Queued message coordinator retired`));",
    "this.options.wasMessageAccepted(e,t.id)||this.serverQueue?.findByClientMessageId(e,t.id)!=null",
  ] },
};

/** Version-family support does not authorize editing incompatible or ambiguous code. */
export function planCodexPatchFile(bytes: Buffer, patch: CodexPatchPattern): Buffer | undefined {
  const text = bytes.toString("utf8");
  if (!bytes.equals(Buffer.from(text, "utf8")) || patch.required.some(anchor => !text.includes(anchor))) throw Error("codex_patch_incompatible_structure");
  if (text.includes(patch.after)) {
    const remaining = text.replace(patch.after, "");
    if (remaining.includes(patch.before) || remaining.includes(patch.after)) throw Error("codex_patch_anchor_mismatch");
    return undefined;
  }
  if (text.split(patch.before).length !== 2) throw Error("codex_patch_anchor_mismatch");
  return Buffer.from(text.replace(patch.before, patch.after), "utf8");
}

export type CodexQueuePatchResult = "skipped" | "busy" | "already-applied" | "applied";
export async function applyCodexQueuePatch(extensionRoot: string, version: string, platform = process.platform): Promise<CodexQueuePatchResult> {
  if (platform !== "win32" || !/^26\.930\.\d+$/.test(version)) return "skipped";
  const manifest = JSON.parse(await fs.readFile(path.join(extensionRoot, "package.json"), "utf8")) as { name?: string; publisher?: string; version?: string };
  if (manifest.publisher !== "openai" || manifest.name !== "chatgpt" || manifest.version !== version) return "skipped";
  const root = await fs.realpath(extensionRoot);
  const lockPath = path.join(root, ".editorlm-codex-queue-patch.lock");
  let lock;
  try { lock = await fs.open(lockPath, "wx"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return "busy"; throw error; }
  const staged: Array<{ file: string; temp: string; original: Buffer; next: Buffer }> = [];
  const changed: typeof staged = [];
  try {
    const readBundle = async (relativePath: string) => {
      const file = path.join(root, relativePath);
      if ((await fs.lstat(file)).isSymbolicLink() || await fs.realpath(file) !== file) throw Error("codex_patch_path_mismatch");
      const original = await fs.readFile(file);
      return { file, original };
    };
    const extension = await readBundle("out/extension.js");
    const candidates: Array<{ file: string; original: Buffer }> = [];
    for (const name of await fs.readdir(path.join(root, "webview/assets"))) {
      if (!/^app-initial-[a-z0-9-]+\.js$/.test(name)) continue;
      const candidate = await readBundle(path.join("webview/assets", name));
      if (candidate.original.includes(codexQueuePatchPatterns.recovery.before)) candidates.push(candidate);
    }
    if (candidates.length !== 1) throw Error("codex_patch_ambiguous_bundle");
    // Fully validate both files before touching either. Bundle names can change between sub-versions.
    for (const [bundle, patch] of [[extension, codexQueuePatchPatterns.release], [candidates[0], codexQueuePatchPatterns.recovery]] as const) {
      const { file, original } = bundle;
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
