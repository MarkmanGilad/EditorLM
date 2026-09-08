import * as fs from "node:fs/promises";
import * as path from "node:path";

import { readProjectSettings } from "./projectSettings.js";

export type ProjectLayoutVersion = 1 | 2;

export const currentProjectLayoutVersion: ProjectLayoutVersion = 2;
export const reservedSourceMaterialFolders = ["starter", "examples", "templates", "excluded"] as const;

export function normalizeProjectPath(value: string): string {
  return value.normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}

export function canonicalEvidenceSourcePath(
  value: string,
  layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion,
): string | undefined {
  const parts = canonicalSourcePathParts(value);
  if (!parts) {
    return undefined;
  }
  if (layoutVersion >= 2
    && reservedSourceMaterialFolders.includes(parts[1]!.toLowerCase() as typeof reservedSourceMaterialFolders[number])) {
    return undefined;
  }
  return parts.join("/");
}

function canonicalSourcePathParts(value: string): string[] | undefined {
  const normalizedSeparators = value.normalize("NFC").replace(/\\/g, "/");
  if (!normalizedSeparators
    || normalizedSeparators.startsWith("/")
    || /^[A-Za-z]:($|\/)/.test(normalizedSeparators)) {
    return undefined;
  }
  const parts = normalizedSeparators.split("/");
  if (parts.length < 2
    || parts.some((part) => part === "" || part === "." || part === "..")
    || parts[0] !== "sources") {
    return undefined;
  }
  return parts;
}

export function isReservedSourceMaterialPath(value: string, layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion): boolean {
  if (layoutVersion < 2) return false;
  const parts = canonicalSourcePathParts(value);
  return Boolean(parts
    && reservedSourceMaterialFolders.includes(parts[1]!.toLowerCase() as typeof reservedSourceMaterialFolders[number]));
}

export function isEvidenceSourcePath(value: string, layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion): boolean {
  return canonicalEvidenceSourcePath(value, layoutVersion) !== undefined;
}

export function requireCanonicalEvidenceSourcePaths(
  values: readonly string[],
  layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion,
): string[] {
  const canonical: string[] = [];
  const invalid: string[] = [];
  for (const value of values) {
    const normalized = canonicalEvidenceSourcePath(value, layoutVersion);
    if (!normalized || normalized !== value.normalize("NFC")) {
      invalid.push(value);
    } else {
      canonical.push(normalized);
    }
  }
  if (invalid.length > 0) {
    throw new Error(`The EditorLM source registry contains noncanonical or unsafe paths: ${invalid.sort().join(", ")}. Re-register these sources before embedding.`);
  }
  return canonical.sort();
}

export async function readProjectLayoutVersion(projectRoot: string): Promise<ProjectLayoutVersion> {
  const settings = await readProjectSettings(projectRoot);
  if (settings) return settings.layoutVersion;
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(projectRoot, ".editorlm", "state", "project-settings.json"), "utf8")) as { layoutVersion?: unknown };
    return parsed.layoutVersion === 2 ? 2 : 1;
  } catch {
    return 1;
  }
}
