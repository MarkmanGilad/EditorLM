import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { ProjectLayoutVersion } from "./projectLayout.js";

export interface EditorLmProjectSettings {
  conversation: "English" | "Hebrew";
  artifact: "English" | "Hebrew";
  layoutVersion: ProjectLayoutVersion;
}

export const projectSettingsRelativePath = path.join(".editorlm", "PROJECT_SETTINGS.md");

export function buildProjectSettingsMarkdown(settings: EditorLmProjectSettings): string {
  const paths = settings.layoutVersion === 2
    ? {
        subject: "work/PROJECT_SUBJECT.md",
        plan: "work/PLAN.md",
        verification: "work/VERIFICATION.md",
        work: "work/",
        starter: "sources/starter/",
        examples: "sources/examples/",
        templates: "sources/templates/",
      }
    : {
        subject: "PROJECT_SUBJECT.md",
        plan: "PLAN.md",
        verification: "VERIFICATION.md",
        work: "draft/ and deliverables/",
        starter: "base/",
        examples: "examples/",
        templates: "templates/",
      };
  const responseRule = settings.conversation === "Hebrew"
    ? "Write every response to the user in Hebrew unless the user explicitly asks to switch languages."
    : "Write every response to the user in English unless the user explicitly asks to switch languages.";

  return `---
editorlm_project_settings: 1
conversation_language: ${settings.conversation}
artifact_language: ${settings.artifact}
layout_version: ${settings.layoutVersion}
---

# EditorLM Project Settings

${responseRule}

Create or substantially rewrite project artifacts in ${settings.artifact}. Preserve quotations and source-language text faithfully; translate only when requested.

## Configured paths

- Project Subject: \`${paths.subject}\`
- Plan: \`${paths.plan}\`
- Verification: \`${paths.verification}\`
- User-facing work: \`${paths.work}\`
- Starter documents: \`${paths.starter}\`
- Examples: \`${paths.examples}\`
- User templates: \`${paths.templates}\`
`;
}

export function parseProjectSettingsMarkdown(content: string): EditorLmProjectSettings | undefined {
  const conversation = content.match(/^conversation_language:\s*(English|Hebrew)\s*$/m)?.[1];
  const artifact = content.match(/^artifact_language:\s*(English|Hebrew)\s*$/m)?.[1];
  const layout = content.match(/^layout_version:\s*([12])\s*$/m)?.[1];
  if (!isLanguage(conversation) || !isLanguage(artifact) || (layout !== "1" && layout !== "2")) return undefined;
  return { conversation, artifact, layoutVersion: Number(layout) as ProjectLayoutVersion };
}

export async function readProjectSettings(projectRoot: string): Promise<EditorLmProjectSettings | undefined> {
  try {
    return parseProjectSettingsMarkdown(await fs.readFile(path.join(projectRoot, projectSettingsRelativePath), "utf8"));
  } catch {
    return undefined;
  }
}

export async function writeProjectSettings(projectRoot: string, settings: EditorLmProjectSettings): Promise<void> {
  const target = path.join(projectRoot, projectSettingsRelativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buildProjectSettingsMarkdown(settings), "utf8");
}

function isLanguage(value: unknown): value is "English" | "Hebrew" {
  return value === "English" || value === "Hebrew";
}
