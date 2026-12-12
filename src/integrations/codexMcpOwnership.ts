import * as fs from "node:fs/promises";
import { dirname, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { addEditorLmMcpSection, removeEditorLmMcpSection, isLegacyEditorLmMcpSection } from "./codexMcpConfig.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";

interface State { schemaVersion: 1; owners: Record<string, { medical: boolean }>; ownedHash?: string }
interface Receipt extends State { pending?: { before: string; after: string; next: State } }
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function ownedCodexSection(content: string): string {
  let owned = false;
  const lines: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) owned = /^\s*\[mcp_servers\.editorlm(?:\.|\])/.test(line);
    if (owned) lines.push(line);
  }
  return lines.join("\n").trim();
}
async function read(path: string): Promise<string> {
  try {
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("codex_mcp_unsafe_path");
    return await fs.readFile(path, "utf8");
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
}
function validate(state: State): void {
  if (state.schemaVersion !== 1 || !state.owners || typeof state.owners !== "object" || Array.isArray(state.owners) || Object.entries(state.owners).some(([id, value]) => !/^[a-f0-9]{64}$/.test(id) || typeof value.medical !== "boolean") || state.ownedHash !== undefined && !/^[a-f0-9]{64}$/.test(state.ownedHash)) throw new Error("codex_mcp_receipt_invalid");
}
function withoutMedicalPermission(content: string): string {
  let skipping = false;
  return content.split(/\r?\n/).filter(line => {
    if (/^\s*\[/.test(line)) skipping = /^\s*\[mcp_servers\.editorlm\.tools\.search_impairment_schedule\]\s*$/.test(line);
    return !skipping;
  }).join("\n").trimEnd() + "\n";
}

/** A shared registration is owned by leases, never by whichever project opens last. */
export async function updateOwnedCodexRegistration(configPath: string, owner: string,
  registration?: { command: string; serverPath: string; registryPath: string; medical: boolean; legacyRegistryPaths?: readonly string[] }): Promise<boolean> {
  return writeOwnedRegistration(configPath, owner, registration);
}

/** Retarget only an intact, already leased registration. No new tools or owner
 * can be granted by desktop startup, and user-authored settings stay intact. */
export async function refreshOwnedCodexRuntime(configPath: string, command: string, serverPath: string, registryPath: string): Promise<boolean> {
  return writeOwnedRegistration(configPath, undefined, {command, serverPath, registryPath, medical:false});
}

async function writeOwnedRegistration(configPath: string, owner: string | undefined,
  registration?: { command: string; serverPath: string; registryPath: string; medical: boolean; legacyRegistryPaths?: readonly string[] }): Promise<boolean> {
  await fs.mkdir(dirname(configPath), { recursive: true });
  if ((await fs.lstat(dirname(configPath))).isSymbolicLink()) throw new Error("codex_mcp_unsafe_path");
  const lockPath = `${configPath}.editorlm.lock`;
  const lock = await acquireOwnedFileLock(lockPath, "codex-mcp-registration");
  try {
    const receiptPath = `${configPath}.editorlm-receipt.json`;
    const current = await read(configPath);
    const encoded = await read(receiptPath);
    let receipt: Receipt = encoded ? JSON.parse(encoded) : { schemaVersion: 1, owners: {} };
    validate(receipt);
    if (receipt.pending) {
      validate(receipt.pending.next);
      if (hash(current) === receipt.pending.after) receipt = receipt.pending.next;
      else if (hash(current) === receipt.pending.before) delete receipt.pending;
      else throw new Error("codex_mcp_recovery_conflict");
      await atomicReplace(receiptPath, JSON.stringify(receipt));
    }
    const existing = ownedCodexSection(current);
    const key = owner === undefined ? undefined : hash(owner);
    let retargeted: string | undefined;
    if (key === undefined) {
      if (!registration || !receipt.ownedHash || !Object.keys(receipt.owners).length || hash(existing) !== receipt.ownedHash) return false;
      const args = /^args = (\[.*\])$/m.exec(existing)?.[1];
      const previous = args && JSON.parse(args)?.[0];
      if (typeof previous !== "string" || previous === registration.serverPath) return false;
      const parent = dirname(dirname(dirname(registration.serverPath)));
      const parts = relative(parent, previous).split(sep);
      if (parts.length !== 3 || !/^\d+\.\d+\.\d+$/.test(parts[0]) || parts[1] !== "mcp" || parts[2] !== "server.js") return false;
      const medical = Object.values(receipt.owners).some(entry => entry.medical);
      if (existing !== addEditorLmMcpSection("", registration.command, previous, registration.registryPath, medical).trim()) return false;
      const oldLine = "args = " + args;
      if (current.indexOf(oldLine) !== current.lastIndexOf(oldLine)) return false;
      retargeted = current.replace(oldLine, () => "args = " + JSON.stringify([registration.serverPath, "--bridge-registry", registration.registryPath]));
    }
    // A failed registration leaves an inventory intent, not a lease. Rolling it
    // back must retire that intent without touching anyone else's configuration.
    if (!registration && (key === undefined || !receipt.owners[key])) return false;
    if (key !== undefined && !encoded && registration && !/\[[^\]\n]*["']editorlm["']/.test(current)
      && [registration.registryPath, ...(registration.legacyRegistryPaths ?? [])]
        .some(legacyRegistry => isLegacyEditorLmMcpSection(existing, legacyRegistry))) {
      // Preserve the original bytes before first adoption. A deterministic,
      // exclusive backup makes interrupted migration safely repeatable.
      const backup = `${configPath}.editorlm-legacy-backup-${hash(current)}`;
      try { await fs.writeFile(backup, current, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (await read(backup) !== current) throw new Error("codex_mcp_recovery_conflict");
      }
      if (await read(configPath) !== current) throw new Error("codex_mcp_concurrent_edit");
      // Pre-receipt installations may still serve projects not in today's
      // inventory. Retain their shared connection and medical permission rather
      // than inventing ownership by only the newly installing project.
      receipt = { schemaVersion: 1, ownedHash: hash(existing), owners: {
        [hash("editorlm-pre-receipt-legacy")]: { medical: true },
      } };
      await atomicReplace(receiptPath, JSON.stringify(receipt));
    }
    if (receipt.ownedHash ? hash(existing) !== receipt.ownedHash : Boolean(existing) || /\[[^\]\n]*["']editorlm["']/.test(current)) throw new Error("codex_mcp_ownership_conflict");
    const owners = { ...receipt.owners };
    if (key !== undefined) {
      if (registration) owners[key] = { medical: registration.medical };
      else delete owners[key];
    }
    // A disabling project cannot select another project's executable or rewrite
    // its live configuration. Retain the existing shared entry while leased.
    const proposed = retargeted ?? (registration ? addEditorLmMcpSection(current, registration.command, registration.serverPath, registration.registryPath, Object.values(owners).some(lease => lease.medical))
      : Object.keys(owners).length ? Object.values(owners).some(lease => lease.medical) ? current : withoutMedicalPermission(current) : removeEditorLmMcpSection(current));
    const nextSection = ownedCodexSection(proposed);
    // Rebuilding the section can move it past unrelated Codex settings or normalize
    // line endings. Neither changes the connection; preserve the original file.
    const next = nextSection === existing ? current : proposed;
    const state: State = { schemaVersion: 1, owners, ...(nextSection ? { ownedHash: hash(nextSection) } : {}) };
    if (next === current && encoded && JSON.stringify(receipt) === JSON.stringify(state)) return false;
    await atomicReplace(receiptPath, JSON.stringify({ ...receipt, pending: { before: hash(current), after: hash(next), next: state } }));
    if (await read(configPath) !== current) throw new Error("codex_mcp_concurrent_edit");
    if (next !== current) await atomicReplace(configPath, next);
    if (Object.keys(owners).length) await atomicReplace(receiptPath, JSON.stringify(state));
    else await fs.unlink(receiptPath).catch(error => { if (error.code !== "ENOENT") throw error; });
    return next !== current;
  } finally { await lock.release(); }
}
