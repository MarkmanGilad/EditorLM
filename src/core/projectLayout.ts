import * as fs from "node:fs/promises";
import * as path from "node:path";

import { readProjectSettings } from "./projectSettings.js";

export type ProjectLayoutVersion = 1 | 2;

export const currentProjectLayoutVersion: ProjectLayoutVersion = 2;
export const reservedSourceMaterialFolders = ["starter", "examples", "templates"] as const;
export const workArtifactPaths = {
  subject: "work/PROJECT_SUBJECT.md",
  plan: "work/PLAN.md",
  verification: "work/VERIFICATION.md",
  unreadablePages: "work/UNREADABLE_PAGES.md",
} as const;

export function normalizeProjectPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}

export function canonicalEvidenceSourcePath(
  value: string,
  layoutVersion: ProjectLayoutVersion = currentProjectLayoutVersion,
): string | undefined {
  const normalizedSeparators = value.replace(/\\/g, "/");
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
  if (layoutVersion >= 2
    && reservedSourceMaterialFolders.includes(parts[1]!.toLowerCase() as typeof reservedSourceMaterialFolders[number])) {
    return undefined;
  }
  return parts.join("/");
}

export function isReservedSourceMaterialPath(value: string, layoutVersion: ProjectLayoutVersion = 2): boolean {
  if (layoutVersion < 2) return false;
  const parts = normalizeProjectPath(value).split("/");
  return parts.length >= 2
    && parts[0].toLowerCase() === "sources"
    && reservedSourceMaterialFolders.includes(parts[1].toLowerCase() as typeof reservedSourceMaterialFolders[number]);
}

export function isEvidenceSourcePath(value: string, layoutVersion: ProjectLayoutVersion = 2): boolean {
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
    if (!normalized || normalized !== value) {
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
