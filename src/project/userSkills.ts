import { agentHosts, isAgentHost, distinctAssetHosts } from "../core/agentHosts.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

import type { AgentHost } from "../capabilities/projectState.js";
import { atomicReplace } from "../shared/atomicReplace.js";

export const userSkillRootRelative = "user Skills";

interface UserSkillStubRecord {
  name: string;
  host: AgentHost;
  source: string;
  sourceSha256: string;
  path: string;
  sha256: string;
}

interface UserSkillStubManifest {
  schemaVersion: 1;
  stubs: UserSkillStubRecord[];
}

interface UserSkillStubManifestRead {
  manifest: UserSkillStubManifest;
  invalid: boolean;
}

export interface UserSkillSyncResult {
  synchronized: number;
  ignored: string[];
}

const synchronizationQueues = new Map<string, Promise<void>>();

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function yamlName(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return JSON.parse(trimmed); } catch { return undefined; }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replaceAll("''", "'");
  return trimmed;
}

function userSkillHeader(content: string, directoryName: string): string | undefined {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return undefined;
  const nameValue = match[1].match(/^name:[ \t]*(.+)$/m)?.[1];
  const description = match[1].match(/^description:[ \t]*(.+)$/m)?.[1]?.trim();
  if (!nameValue || !description || yamlName(nameValue) !== directoryName) return undefined;
  return match[0].trimEnd();
}

function stubContent(header: string, source: string): string {
  return `${header}\n\n# User skill\n\nRead and follow the complete user-authored skill at \`${source}\` before using this skill. Resolve every relative reference against that source skill's directory. The source file is user-owned; do not modify it unless the user asks.\n`;
}

async function readManifest(target: string): Promise<UserSkillStubManifestRead> {
  try {
    const value = JSON.parse(await fs.readFile(target, "utf8")) as UserSkillStubManifest;
    if (value?.schemaVersion !== 1 || !Array.isArray(value.stubs)) throw Error("user_skill_manifest_invalid");
    const paths = new Set<string>();
    for (const record of value.stubs) {
      const expectedSource = `${userSkillRootRelative}/${record?.name}/SKILL.md`;
      const expectedPath = isAgentHost(record?.host) ? `${agentHosts[record.host].skillsDir}/${record.name}/SKILL.md` : undefined;
      if (!record || !/^[a-z][a-z0-9-]{0,63}$/.test(record.name) || !isAgentHost(record.host) ||
        record.source !== expectedSource || record.path !== expectedPath || paths.has(record.path) ||
        !/^[a-f0-9]{64}$/.test(record.sourceSha256) || !/^[a-f0-9]{64}$/.test(record.sha256)) throw Error("user_skill_manifest_invalid");
      paths.add(record.path);
    }
    return { manifest: value, invalid: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { manifest: { schemaVersion: 1, stubs: [] }, invalid: false };
    if (error instanceof SyntaxError || error instanceof Error && error.message === "user_skill_manifest_invalid") {
      return { manifest: { schemaVersion: 1, stubs: [] }, invalid: true };
    }
    throw error;
  }
}

async function readOptional(target: string): Promise<string | undefined> {
  try { return await fs.readFile(target, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export function isUserSkillPath(projectRoot: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(projectRoot), path.resolve(candidate));
  const root = userSkillRootRelative.replaceAll("/", path.sep);
  return relative === root || relative.startsWith(`${root}${path.sep}`);
}

/** Create separate native discovery stubs without copying or modifying user-authored skills. */
export async function syncUserSkillEnvelopes(projectRoot: string, hosts: readonly AgentHost[]): Promise<UserSkillSyncResult> {
  const key = path.resolve(projectRoot);
  const queued = (synchronizationQueues.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => syncUserSkillEnvelopesNow(key, hosts));
  const marker = queued.then(() => undefined, () => undefined);
  synchronizationQueues.set(key, marker);
  try { return await queued; }
  finally { if (synchronizationQueues.get(key) === marker) synchronizationQueues.delete(key); }
}

async function syncUserSkillEnvelopesNow(projectRoot: string, hosts: readonly AgentHost[]): Promise<UserSkillSyncResult> {
  const sourceRoot = path.join(projectRoot, ...userSkillRootRelative.split("/"));
  const manifestPath = path.join(projectRoot, ".editorlm", "state", "user-skill-stubs.json");
  const manifestRead = await readManifest(manifestPath);
  const previous = manifestRead.manifest;
  const ignored: string[] = [];
  if (manifestRead.invalid) ignored.push("user-skill discovery receipt was invalid; existing native skills were preserved");
  const next: Array<UserSkillStubRecord & { content: string; absolutePath: string }> = [];
  await fs.mkdir(sourceRoot, { recursive: true });

  const entries = (await fs.readdir(sourceRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const source = `${userSkillRootRelative}/${entry.name}/SKILL.md`;
    const body = await readOptional(path.join(sourceRoot, entry.name, "SKILL.md"));
    if (body === undefined) continue; // An empty folder is not yet a skill and needs no warning.
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(entry.name) || entry.name.startsWith("editorlm-")) {
      ignored.push(`${entry.name}: invalid or reserved skill name`);
      continue;
    }
    const header = userSkillHeader(body, entry.name);
    if (!body || !header) {
      ignored.push(`${entry.name}: SKILL.md needs matching name and description frontmatter`);
      continue;
    }
    for (const host of distinctAssetHosts(hosts, "skillsDir")) {
      const relativePath = `${agentHosts[host].skillsDir}/${entry.name}/SKILL.md`;
      const content = stubContent(header, source);
      next.push({ name: entry.name, host, source, sourceSha256: sha256(body), path: relativePath, sha256: sha256(content), content,
        absolutePath: path.join(projectRoot, ...relativePath.split("/")) });
    }
  }

  const conflicts = new Set<string>();
  const unchanged = new Set<string>();
  for (const item of next) {
    const current = await readOptional(item.absolutePath);
    if (current === item.content) { unchanged.add(item.path); continue; }
    if (current === undefined) continue;
    const owned = previous.stubs.find(record => record.path === item.path);
    if (!owned || sha256(current) !== owned.sha256) {
      conflicts.add(item.path);
      ignored.push(`${item.name}: ${item.host} already has a different native skill`);
    }
  }

  const applied = next.filter(item => !conflicts.has(item.path));
  for (const item of applied) {
    if (unchanged.has(item.path)) continue;
    await fs.mkdir(path.dirname(item.absolutePath), { recursive: true });
    await atomicReplace(item.absolutePath, item.content);
  }

  const nextPaths = new Set(applied.map(item => item.path));
  const retained: UserSkillStubRecord[] = [];
  for (const record of previous.stubs) {
    if (nextPaths.has(record.path)) continue;
    const absolutePath = path.join(projectRoot, ...record.path.split("/"));
    const current = await readOptional(absolutePath);
    if (current !== undefined && sha256(current) !== record.sha256) {
      retained.push(record); // Preserve a user-modified generated stub.
      continue;
    }
    if (current !== undefined) await fs.rm(absolutePath, { force: true });
  }

  const manifest: UserSkillStubManifest = { schemaVersion: 1, stubs: [
    ...applied.map(({ content: _content, absolutePath: _absolutePath, ...record }) => record),
    ...retained,
  ] };
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  if (await readOptional(manifestPath) !== serialized) await atomicReplace(manifestPath, serialized);
  return { synchronized: applied.length, ignored };
}
