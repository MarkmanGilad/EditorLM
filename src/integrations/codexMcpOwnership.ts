import * as fs from "node:fs/promises";
import { dirname, win32, posix } from "node:path";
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
interface Registration {
  command: string;
  serverPath: string;
  registryPath: string;
  medical: boolean;
  legacyRegistryPaths?: readonly string[];
  /** Bound to the exact file and owners shown for explicit approval, never supplied by startup. */
  tagApproval?: string;
}

function owns(section: string, receipt: Receipt) {
  return !!receipt.ownedHash && Object.keys(receipt.owners).length > 0 && hash(section) === receipt.ownedHash;
}

function exactTemplate(section: string, receipt: Receipt, registration: Pick<Registration, "command" | "serverPath" | "registryPath">) {
  const medical = Object.values(receipt.owners).some(owner => owner.medical);
  for (const policy of ["current", "beforeTags"] as const) {
    if (section === addEditorLmMcpSection("", registration.command, registration.serverPath, registration.registryPath, medical, policy).trim())
      return policy;
  }
  return undefined;
}

function registeredRuntime(section: string) {
  const args = /^args = (\[.*\])$/m.exec(section)?.[1];
  if (!args) return;
  try {
    const parsed = JSON.parse(args);
    const command = JSON.parse(/^command = (.*)$/m.exec(section)?.[1] ?? "null");
    if (typeof command === "string" && Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[2] === "string")
      return { command, serverPath: parsed[0] as string, registryPath: parsed[2] as string };
  } catch { /* A malformed command is never a retargeting candidate. */ }
}

// A complete historical policy can still discover and request the new tools.
// A missing block or an edited receipt is not proof of that policy.
export async function existingTagPolicy(configPath: string, content: string, command: string, serverPath: string,
  registryPath: string, medical: boolean, owner?: string): Promise<string | undefined> {
  const encoded = await read(configPath + ".editorlm-receipt.json");
  if (!encoded) return;
  const receipt: Receipt = JSON.parse(encoded);
  validate(receipt);
  const section = ownedCodexSection(content);
  if (receipt.pending || !owns(section, receipt) || (owner && !receipt.owners[hash(owner)]) ||
    (medical && !Object.values(receipt.owners).some(item => item.medical)) ||
    exactTemplate(section, receipt, { command, serverPath, registryPath }) !== "beforeTags") return;
  return hash(JSON.stringify([owner, content, encoded]));
}

/** Keep other tables, spacing and native line endings in their original places. */
function substituteSection(content: string, section: string, replacement: string): string {
  const eol = content.includes(section) ? "\n" : "\r\n";
  const needle = section.replaceAll("\n", eol);
  const position = content.indexOf(needle);
  if (position === -1 || position !== content.lastIndexOf(needle)) throw Error("codex_mcp_ownership_conflict");
  return content.slice(0, position) + replacement.replaceAll("\n", eol) + content.slice(position + needle.length);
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
  registration?: Registration): Promise<boolean> {
  return writeOwnedRegistration(configPath, owner, registration);
}

/** Retarget only an intact, already leased registration. No new tools or owner
 * can be granted by desktop startup, and user-authored settings stay intact. */
export async function refreshOwnedCodexRuntime(configPath: string, command: string, serverPath: string, registryPath: string): Promise<boolean> {
  return writeOwnedRegistration(configPath, undefined, {command, serverPath, registryPath, medical:false});
}

async function writeOwnedRegistration(configPath: string, owner: string | undefined,
  registration?: Registration): Promise<boolean> {
  await fs.mkdir(dirname(configPath), { recursive: true });
  if ((await fs.lstat(dirname(configPath))).isSymbolicLink()) throw new Error("codex_mcp_unsafe_path");
  const lockPath = `${configPath}.editorlm.lock`;
  const lock = await acquireOwnedFileLock(lockPath, "codex-mcp-registration");
  try {
    const receiptPath = `${configPath}.editorlm-receipt.json`;
    const current = await read(configPath);
    let encoded = await read(receiptPath);
    let receipt: Receipt = encoded ? JSON.parse(encoded) : { schemaVersion: 1, owners: {} };
    validate(receipt);
    if (receipt.pending) {
      validate(receipt.pending.next);
      if (hash(current) === receipt.pending.after) receipt = receipt.pending.next;
      else if (hash(current) === receipt.pending.before) delete receipt.pending;
      else throw new Error("codex_mcp_recovery_conflict");
      encoded = JSON.stringify(receipt);
      await atomicReplace(receiptPath, encoded);
    }
    const existing = ownedCodexSection(current);
    const key = owner === undefined ? undefined : hash(owner);
    const prior = registeredRuntime(existing);
    const previous = prior?.serverPath;
    // Compare a known writer, never execute or copy an untrusted command. A later
    // trusted command change must not silently widen the user's tool policy.
    const policy = registration && prior && owns(existing, receipt)
      ? exactTemplate(existing, receipt, prior) : undefined;
    let retargeted: string | undefined;
    if (key === undefined) {
      if (!registration || !policy || !previous || previous === registration.serverPath ||
          prior?.command !== registration.command || prior.registryPath !== registration.registryPath) return false;
      const paths = /^[A-Za-z]:[\\/]/.test(registration.serverPath) ? win32 : posix;
      const parent = paths.dirname(paths.dirname(paths.dirname(registration.serverPath)));
      const ownedPath = (candidate: string) => {
        const parts = paths.relative(parent, candidate).split(paths.sep);
        return paths.isAbsolute(candidate) && parts.length === 3 && /^\d+\.\d+\.\d+$/.test(parts[0]) &&
          candidate === paths.join(parent, parts[0], "mcp", "server.js");
      };
      if (paths.basename(parent) !== "mcp-runtimes" || !ownedPath(previous) || !ownedPath(registration.serverPath)) return false;
      const argsLine = (server: string) => "args = " + JSON.stringify([server, "--bridge-registry", registration.registryPath]);
      const oldLine = argsLine(previous);
      if (!current.includes(oldLine) || current.indexOf(oldLine) !== current.lastIndexOf(oldLine)) return false;
      retargeted = current.replace(oldLine, () => argsLine(registration.serverPath));
    }
    if (registration?.tagApproval !== undefined && (!key || !receipt.owners[key] || policy !== "beforeTags" ||
        prior?.command !== registration.command || prior.registryPath !== registration.registryPath ||
        previous !== registration.serverPath || registration.tagApproval !== hash(JSON.stringify([owner, current, encoded]))))
      throw Error("codex_mcp_concurrent_edit");
    // Ownership alone is insufficient to replace an unfamiliar approval policy.
    if (registration && receipt.ownedHash && !policy) throw Error("codex_mcp_ownership_conflict");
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
      encoded = JSON.stringify(receipt);
      await atomicReplace(receiptPath, encoded);
    }
    if (receipt.ownedHash ? !owns(existing, receipt) : Boolean(existing) || /\[[^\]\n]*["']editorlm["']/.test(current)) throw new Error("codex_mcp_ownership_conflict");
    const owners = { ...receipt.owners };
    if (key !== undefined) {
      if (registration) owners[key] = { medical: registration.medical };
      else delete owners[key];
    }
    // A disabling project cannot select another project's executable or rewrite
    // its live configuration. Retain the existing shared entry while leased.
    const medical = Object.values(owners).some(lease => lease.medical);
    let proposed = retargeted;
    if (proposed === undefined && registration) {
      const keepPolicy = policy === "beforeTags" && registration.tagApproval === undefined;
      const render = (base: string) => addEditorLmMcpSection(base, registration.command, registration.serverPath,
        registration.registryPath, medical, keepPolicy ? "beforeTags" : "current");
      const replacement = render("").trim();
      proposed = existing === replacement ? current : policy
        ? substituteSection(current, existing, replacement) : render(current);
    }
    proposed ??= Object.keys(owners).length ? medical ? current : withoutMedicalPermission(current) : removeEditorLmMcpSection(current);
    const nextSection = ownedCodexSection(proposed);
    // Rebuilding the section can move it past unrelated Codex settings or normalize
    // line endings. Neither changes the connection; preserve the original file.
    const next = nextSection === existing ? current : proposed;
    const state: State = { schemaVersion: 1, owners, ...(nextSection ? { ownedHash: hash(nextSection) } : {}) };
    if (next === current && encoded && JSON.stringify(receipt) === JSON.stringify(state)) return false;
    if (await read(receiptPath) !== encoded || await read(configPath) !== current) throw Error("codex_mcp_concurrent_edit");
    await atomicReplace(receiptPath, JSON.stringify({ ...receipt, pending: { before: hash(current), after: hash(next), next: state } }));
    if (await read(configPath) !== current) throw new Error("codex_mcp_concurrent_edit");
    if (next !== current) await atomicReplace(configPath, next);
    if (Object.keys(owners).length) await atomicReplace(receiptPath, JSON.stringify(state));
    else await fs.unlink(receiptPath).catch(error => { if (error.code !== "ENOENT") throw error; });
    return next !== current;
  } finally { await lock.release(); }
}
