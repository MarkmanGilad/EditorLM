import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The retained MCP runtime carries the same build version as package.json. */
export function clientVersion(): string {
  let version: unknown;
  try { version = readFileSync(join(__dirname, "..", "complete"), "utf8").trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    version = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "package.json"), "utf8")).version;
  }
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error("client_version_invalid");
  return version;
}
