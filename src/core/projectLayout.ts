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
export function isReservedSourceMaterialPath(value: string, layoutVersion: ProjectLayoutVersion = 2): boolean {
  if (layoutVersion < 2) return false;
  const parts = normalizeProjectPath(value).split("/");
  return parts.length >= 2
    && parts[0].toLowerCase() === "sources"
    && reservedSourceMaterialFolders.includes(parts[1].toLowerCase() as typeof reservedSourceMaterialFolders[number]);
}

export function isEvidenceSourcePath(value: string, layoutVersion: ProjectLayoutVersion = 2): boolean {
  const normalized = normalizeProjectPath(value);
  return normalized.toLowerCase().startsWith("sources/")
    && !normalized.includes("../")
    && !path.isAbsolute(value)
    && !isReservedSourceMaterialPath(normalized, layoutVersion);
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
