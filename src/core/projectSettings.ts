import * as fs from "node:fs/promises";
import * as path from "node:path";

import { workDocumentPaths, workFilenameRule } from "./workDocumentPaths.js";

import type { ProjectLayoutVersion } from "./projectLayout.js";
import { languageLocales, projectLanguage, validateOcrLanguages, type ProjectLanguage } from "./languages.js";

export interface EditorLmProjectSettings {
  conversation: ProjectLanguage;
  artifact: ProjectLanguage;
  ocrLanguages?: string[];
  layoutVersion: ProjectLayoutVersion;
}

export const projectSettingsRelativePath = path.join(".editorlm", "PROJECT_SETTINGS.md");

export function buildProjectSettingsMarkdown(settings: EditorLmProjectSettings): string {
  const paths = settings.layoutVersion === 2
    ? {
        ...workDocumentPaths(settings.artifact),
        work: "work/",
        starter: "sources/starter/",
        examples: "sources/examples/",
        templates: "sources/templates/",
        excluded: "sources/excluded/",
      }
    : {
        plan: "PLAN.md",
        verification: "VERIFICATION.md",
        work: "draft/ and deliverables/",
        starter: "base/",
        examples: "examples/",
        templates: "templates/",
        excluded: "excluded/",
      };
  const responseRule = `Write every response to the user in ${settings.conversation} unless the user explicitly asks to switch languages.`;

  return `---
editorlm_project_settings: 2
conversation_language: ${languageLocales[settings.conversation]}
artifact_language: ${languageLocales[settings.artifact]}
ocr_languages: ${validateOcrLanguages(settings.ocrLanguages ?? ["eng", "heb"]).join(",")}
layout_version: ${settings.layoutVersion}
---

# EditorLM Project Settings

${responseRule}

Create or substantially rewrite project artifacts in ${settings.artifact}. Preserve quotations and source-language text faithfully; translate only when requested.

${workFilenameRule(settings.artifact)}

## Configured paths

- Plan: \`${paths.plan}\`
- Verification: \`${paths.verification}\`
- Medical evidence: \`${workDocumentPaths(settings.artifact).medicalEvidence}\`
- Medical summary: \`${workDocumentPaths(settings.artifact).medicalSummary}\`
- Evidence gaps: \`${workDocumentPaths(settings.artifact).evidenceGaps}\`
- Unclear source pages: \`${workDocumentPaths(settings.artifact).unreadablePages}\`
- Packet contents: \`${workDocumentPaths(settings.artifact).contents}\`
- Delivery intermediate: \`${workDocumentPaths(settings.artifact).delivery}\`
- User-facing work: \`${paths.work}\`
- Starter documents: \`${paths.starter}\`
- Examples: \`${paths.examples}\`
- User templates: \`${paths.templates}\`
- Excluded documents (not processed or indexed): \`${paths.excluded}\`
`;
}

export function parseProjectSettingsMarkdown(content: string): EditorLmProjectSettings | undefined {
  // The renderer and the writer must agree on one choice. Never silently accept
  // the first of two conflicting fields or repair the user's project on open.
  for (const key of ["conversation_language", "artifact_language", "ocr_languages"]) {
    if ([...content.matchAll(new RegExp(`^${key}:`, "gm"))].length > 1) throw Error("project_settings_invalid");
  }
  const schema = content.match(/^editorlm_project_settings:\s*(\d+)\s*$/m)?.[1];
  if (schema && schema !== "1" && schema !== "2") throw new Error("project_settings_schema_unsupported");
  const conversation = content.match(/^conversation_language:[ \t]*([^\r\n]+)$/m)?.[1].trim();
  const artifact = content.match(/^artifact_language:[ \t]*([^\r\n]+)$/m)?.[1].trim();
  const layout = content.match(/^layout_version:\s*([12])\s*$/m)?.[1];
  if (!conversation || !artifact || (layout !== "1" && layout !== "2")) throw new Error("project_settings_invalid");
  const ocr = content.match(/^ocr_languages:[ \t]*([^\r\n]+)$/m)?.[1].trim();
  if (schema === "2" && !ocr) throw new Error("project_settings_invalid");
  return { conversation: projectLanguage(conversation), artifact: projectLanguage(artifact), layoutVersion: Number(layout) as ProjectLayoutVersion,
    ...(schema === "2" ? { ocrLanguages: validateOcrLanguages(ocr!.split(",")) } : {}) };
}

export async function readProjectSettings(projectRoot: string): Promise<EditorLmProjectSettings | undefined> {
  try {
    return parseProjectSettingsMarkdown(await fs.readFile(path.join(projectRoot, projectSettingsRelativePath), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Update only canonical language fields/rules; preserve every other user byte. */
export function updateProjectLanguageSettings(content: string, selection: Pick<EditorLmProjectSettings, "conversation" | "artifact" | "ocrLanguages">): string {
  const previous = parseProjectSettingsMarkdown(content)!;
  const next = { conversation: projectLanguage(selection.conversation), artifact: projectLanguage(selection.artifact), ocrLanguages: validateOcrLanguages(selection.ocrLanguages ?? previous.ocrLanguages ?? ["eng", "heb"]) };
  const changes: [string, string][] = [
    [`Write every response to the user in ${previous.conversation} unless the user explicitly asks to switch languages.`, `Write every response to the user in ${next.conversation} unless the user explicitly asks to switch languages.`],
    [`Create or substantially rewrite project artifacts in ${previous.artifact}. Preserve quotations and source-language text faithfully; translate only when requested.`, `Create or substantially rewrite project artifacts in ${next.artifact}. Preserve quotations and source-language text faithfully; translate only when requested.`],
  ];
  if (previous.artifact !== next.artifact && previous.layoutVersion === 2) {
    const oldPaths = workDocumentPaths(previous.artifact);
    const newPaths = workDocumentPaths(next.artifact);
    const labels: Record<keyof typeof oldPaths, string> = {
      plan: "Plan", verification: "Verification",
      medicalEvidence: "Medical evidence", medicalSummary: "Medical summary",
      evidenceGaps: "Evidence gaps", unreadablePages: "Unclear source pages",
      contents: "Packet contents", delivery: "Delivery intermediate",
    };
    for (const key of Object.keys(oldPaths) as Array<keyof typeof oldPaths>) {
      changes.push([`- ${labels[key]}: \`${oldPaths[key]}\``, `- ${labels[key]}: \`${newPaths[key]}\``]);
    }
    changes.push([workFilenameRule(previous.artifact), workFilenameRule(next.artifact)]);
  }
  let updated = content;
  for (const [before, after] of changes) {
    if (before === after) continue;
    if (updated.split(before).length !== 2) throw Error("project_settings_language_rule_conflict");
    updated = updated.replace(before, after);
  }
  for (const [field, value] of [["conversation_language", languageLocales[next.conversation]], ["artifact_language", languageLocales[next.artifact]], ["ocr_languages", next.ocrLanguages.join(",")]]) {
    const pattern = new RegExp(`^${field}:[^\\r\\n]*`, "gm");
    if ([...updated.matchAll(pattern)].length !== 1) throw Error("project_settings_language_field_conflict");
    updated = updated.replace(pattern, `${field}: ${value}`);
  }
  return updated;
}

export async function writeProjectSettings(projectRoot: string, settings: EditorLmProjectSettings): Promise<void> {
  const target = path.join(projectRoot, projectSettingsRelativePath);
  await readProjectSettings(projectRoot); // Refuse to overwrite unknown schemas or malformed settings.
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buildProjectSettingsMarkdown(settings), "utf8");
}
