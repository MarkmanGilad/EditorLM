import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { defaultProjectFolders } from "../core/projectWorkflow.js";

export interface ProjectLanguages {
  conversation: string;
  artifact: string;
}

const defaultSkillNames = [
  "project-context",
  "source-processing",
  "research",
  "plan",
  "draft",
  "review",
  "verify",
] as const;

export async function initializeProject(
  rootPath: string,
  languages: ProjectLanguages,
): Promise<void> {
  await Promise.all(
    defaultProjectFolders.map((folder) => mkdir(join(rootPath, folder), { recursive: true })),
  );

  await Promise.all([
    writeIfMissing(join(rootPath, "AGENTS.md"), buildProjectAgents(languages)),
    writeIfMissing(join(rootPath, "PROJECT_CONTEXT.md"), buildProjectContext()),
    ...defaultSkillNames.map((skillName) =>
      writeIfMissing(
        join(rootPath, "skills", skillName, "SKILL.md"),
        buildDefaultSkill(skillName, languages.conversation),
      ),
    ),
  ]);
}

async function writeIfMissing(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, content, { encoding: "utf8", flag: "wx" });
  } catch (error: unknown) {
    if (isAlreadyExists(error)) {
      return;
    }
    throw error;
  }
}

function isAlreadyExists(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "EEXIST";
}

function buildProjectAgents(languages: ProjectLanguages): string {
  return `# EditorLM Project Guide

## Language

- Converse with the user in: ${languages.conversation}
- Create or substantially rewrite project artifacts in: ${languages.artifact}
- Default skill instructions are written for: ${languages.conversation}
- Preserve quotations and source-language text faithfully; translate only when the user asks.

## Project navigation

Read \`PROJECT_CONTEXT.md\` before source-grounded work.

## Evidence and excluded documents

Use \`sources/\` as the active source corpus. \`excluded/\` contains documents deliberately outside the corpus: do not use them as evidence unless the user explicitly asks.
`;
}

function buildProjectContext(): string {
  return `# Project Context

## Active Project Subject

- Create or select [Project Subject](planning/project_subject.md) with Codex.

## Sources and processed knowledge

- Original sources: [sources/](sources/)
- [Excluded documents](excluded/) — intentionally outside the active corpus
- [Corpus map](knowledge/corpus/CORPUS_MAP.md) — available after Source Processing

## Working artifacts and skills

- [Planning](planning/)
- [Drafts](draft/)
- [Skills](skills/)

## Evidence

Use material in \`sources/\` as project evidence. Use \`excluded/\` only when the user explicitly requests it.
`;
}

function buildDefaultSkill(skillName: string, conversationLanguage: string): string {
  return `# ${skillName}

Converse with the user in ${conversationLanguage}.

This is an editable EditorLM project skill. Use normal Codex conversation and file-edit approval behavior. Do not create a separate chat or workflow engine.
`;
}
