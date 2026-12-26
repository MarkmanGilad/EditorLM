import { localGuidanceDirectory } from "./claudePortableLauncher.js";
import { copilotAgentHost } from "../core/agentHosts.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { parseServiceDeployment } from "../gateway/serviceDeployment.js";
import { approvedSupportOrigin } from "../shared/issueReport.js";
import { hostMcpConfigPath, listTrackedRegistrations } from "./registrationInventory.js";

interface RuntimeContext {
  globalStorageUri: { fsPath: string };
  extensionPath: string;
  extension: { packageJSON: { version?: unknown } };
}

/** Retained, versioned runtime shared by host adapters; never registers a provider. */
export async function installMcpRuntime(context: RuntimeContext): Promise<{ serverPath: string; changed: boolean }> {
  const version = String(context.extension.packageJSON.version ?? "");
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) throw new Error("mcp_runtime_version_invalid");
  const parent = path.join(context.globalStorageUri.fsPath, "mcp-runtimes");
  const destination = path.join(parent, version);
  const serverPath = path.join(destination, "mcp", "server.js");
  async function ready(): Promise<boolean> {
    try {
      return (await fs.readFile(path.join(destination, "complete"), "utf8")) === version && (await fs.stat(serverPath)).isFile();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  if (await ready()) return { serverPath, changed: false };
  await fs.mkdir(parent, { recursive: true });
  const staging = path.join(parent, `.staging-${randomUUID()}`);
  await fs.mkdir(staging);
  try {
    for (const folder of ["mcp", "embedding", "gateway", "shared", "core", "tools", "sources"]) {
      await fs.cp(path.join(context.extensionPath, "out", "src", folder), path.join(staging, folder), { recursive: true, force: false, errorOnExist: true });
    }
    await fs.mkdir(path.join(staging, "project"));
    for (const file of ["projectMigrationGate", "projectMigrationInspection", "coreSkillDeclaration", "workDocuments"]) {
      await fs.copyFile(path.join(context.extensionPath, "out", "src", "project", `${file}.js`), path.join(staging, "project", `${file}.js`));
    }
    await fs.cp(path.join(context.extensionPath, "resources", "project-shell", "skills", "stubs"), path.join(staging, "resources", "project-shell", "skills", "stubs"), { recursive: true });
    // Retain a standalone cleanup helper after VS Code removes the extension files.
    await fs.mkdir(path.join(staging, "integrations"));
    for (const file of ["uninstall", "registrationInventory", "copilotImageCleanup", "copilotImageTransport", "codexMcpOwnership", "codexMcpConfig", "claudeMcpRegistration", "claudeMcpConfig", "claudeGuidanceRegistration", "claudePortableLauncher"]) {
      await fs.copyFile(path.join(context.extensionPath, "out", "src", "integrations", `${file}.js`), path.join(staging, "integrations", `${file}.js`));
    }
    await fs.mkdir(path.join(staging, "node_modules", "@dqbd"), { recursive: true });
    await fs.cp(path.join(context.extensionPath, "resources", "runtime-dependencies", "tiktoken"), path.join(staging, "node_modules", "@dqbd", "tiktoken"), { recursive: true });
    // Copy only the approved public origin. No provider keys or account data go into the runtime.
    let supportOrigin: string | undefined;
    try {
      const raw = await fs.readFile(path.join(context.extensionPath, "desktop-service.json"), "utf8");
      supportOrigin = approvedSupportOrigin(parseServiceDeployment(JSON.parse(raw)).origins["account-web"]);
    } catch { /* Missing or invalid installation metadata disables support submission only. */ }
    if (supportOrigin) await fs.writeFile(path.join(staging, "support-origin"), supportOrigin, { flag: "wx", mode: 0o600 });
    await fs.writeFile(path.join(staging, "complete"), version, { flag: "wx" });
    await fs.rename(staging, destination).catch(async error => {
      // Another host may have published this same immutable version concurrently.
      if (!await ready()) throw error;
    });
    if (!await ready()) throw new Error("mcp_runtime_incomplete");
    return { serverPath, changed: true };
  } finally {
    // Only this invocation's freshly created staging directory is disposable.
    await fs.rm(staging, { recursive: true, force: true });
  }
}

/** Remove only complete old runtimes that no tracked host configuration still references. */
export async function pruneUnreferencedMcpRuntimes(context: RuntimeContext, registrationRoot?: string): Promise<number> {
  const parent = path.join(context.globalStorageUri.fsPath, "mcp-runtimes");
  const current = String(context.extension.packageJSON.version ?? "");
  const entries = await listTrackedRegistrations(registrationRoot);
  const configurations: string[] = [];
  for (const entry of entries) {
    if (entry.host === copilotAgentHost) {
      if (entry.configPath) configurations.push(entry.configPath);
      else return 0; // Without retention evidence, preserve all runtimes.
      continue;
    }
    if (entry.host === "claude-code") configurations.push(await fs.readFile(path.join(localGuidanceDirectory(entry.project), "binding.json"), "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; }));
    if (entry.host === "claude-code") configurations.push(await fs.readFile(path.join(entry.project, ".claude", "settings.json"), "utf8").catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }));
    const configPath = hostMcpConfigPath(entry.host, entry.project, entry.configPath!);
    try { configurations.push(await fs.readFile(configPath, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  let removed = 0;
  for (const item of await fs.readdir(parent, { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  })) {
    if (!item.isDirectory() || item.name === current || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(item.name)) continue;
    const target = path.join(parent, item.name);
    const stat = await fs.lstat(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    const marker = await fs.readFile(path.join(target, "complete"), "utf8").catch(() => "");
    if (marker !== item.name) continue;
    const referenced = configurations.some(content => content.includes(target) || content.includes(JSON.stringify(target).slice(1, -1)));
    if (referenced) continue;
    await fs.rm(target, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
