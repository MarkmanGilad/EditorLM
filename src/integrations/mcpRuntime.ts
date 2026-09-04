import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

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
    for (const folder of ["mcp", "embedding", "gateway", "shared", "core", "tools"]) {
      await fs.cp(path.join(context.extensionPath, "out", "src", folder), path.join(staging, folder), { recursive: true, force: false, errorOnExist: true });
    }
    // Retain a standalone cleanup helper after VS Code removes the extension files.
    await fs.mkdir(path.join(staging, "integrations"));
    for (const file of ["uninstall", "registrationInventory", "codexMcpOwnership", "codexMcpConfig", "claudeMcpRegistration", "claudeMcpConfig"]) {
      await fs.copyFile(path.join(context.extensionPath, "out", "src", "integrations", `${file}.js`), path.join(staging, "integrations", `${file}.js`));
    }
    await fs.mkdir(path.join(staging, "node_modules", "@dqbd"), { recursive: true });
    await fs.cp(path.join(context.extensionPath, "resources", "runtime-dependencies", "tiktoken"), path.join(staging, "node_modules", "@dqbd", "tiktoken"), { recursive: true });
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
