import { access, appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
    writeIfMissing(join(rootPath, "docs", "PROJECT_MAP.md"), buildProjectMap()),
    ...defaultSkillNames.map((skillName) =>
      writeIfMissing(
        join(rootPath, "skills", skillName, "SKILL.md"),
        buildDefaultSkill(skillName, languages.conversation),
      ),
    ),
  ]);
}

export async function migrateProjectMapName(rootPath: string): Promise<void> {
  const newPath = join(rootPath, "docs", "PROJECT_MAP.md");
  if (await pathExists(newPath)) {
    return;
  }

  for (const oldPath of [join(rootPath, "PROJECT_MAP.md"), join(rootPath, "PROJECT_CONTEXT.md")]) {
    if (await pathExists(oldPath)) {
      await mkdir(dirname(newPath), { recursive: true });
      await rename(oldPath, newPath);
      return;
    }
  }
}

export async function upgradeProjectSubjectStartGuidance(rootPath: string): Promise<void> {
  const agentsPath = join(rootPath, "AGENTS.md");
  let content: string;
  try {
    content = await readFile(agentsPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }

  if (!content.includes("editorlm-project-subject-start: v2")) {
    await appendFile(agentsPath, `\n${projectSubjectStartGuidance()}\n`, "utf8");
  }
  await upgradeEvidenceGapSkill(rootPath);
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

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function buildProjectAgents(languages: ProjectLanguages): string {
  return `# EditorLM Project Guide

## Language

- Converse with the user in: ${languages.conversation}
- Create or substantially rewrite project artifacts in: ${languages.artifact}
- Default skill instructions are written for: ${languages.conversation}
- Preserve quotations and source-language text faithfully; translate only when the user asks.

## Project navigation

Read \`docs/PROJECT_MAP.md\` before source-grounded work.

${projectSubjectStartGuidance()}

## Evidence and excluded documents

Use \`sources/\` as the active source corpus. \`excluded/\` contains documents deliberately outside the corpus: do not use them as evidence unless the user explicitly asks.
`;
}

function projectSubjectStartGuidance(): string {
  return `<!-- editorlm-project-subject-start: v2 -->
## EditorLM Project Subject start

When the user says \`Start Project Subject\`, immediately read and follow \`skills/project-context/SKILL.md\`. Begin by asking exactly: **What are you writing, and what will be your sources?** Ask at most one focused follow-up question at a time, and only if the answer is not clear enough to direct Source Processing. Do not turn this step into planning, outlining, or a long questionnaire. When the subject is clear enough, briefly summarize it and ask whether the user wants a draft. Do not create \`planning/project_subject.md\` until the user has provided enough context and asks for a draft. Do not wait for the user to open or explain the skill file.`;
}

function buildProjectMap(): string {
  return `# Project Map

## Active Project Subject

- [Project Subject](../planning/project_subject.md) is the user-and-Codex working artifact. Create it only after the user has supplied enough context. It becomes active after the user agrees it and its top frontmatter contains \`editorlm_project_subject: agreed\`.

## Sources and processed knowledge

- Original sources: [sources/](../sources/)
- [Excluded documents](../excluded/) — intentionally outside the active corpus
- [Corpus map](../knowledge/corpus/CORPUS_MAP.md) — available after Source Processing

## Working artifacts and skills

- [Planning](../planning/)
- [Drafts](../draft/)
- [Skills](../skills/)

## Evidence

Use material in \`sources/\` as project evidence. Use \`excluded/\` only when the user explicitly requests it.
`;
}

function buildDefaultSkill(skillName: string, conversationLanguage: string): string {
  if (skillName === "project-context") {
    return `# Project Subject

Converse with the user in ${conversationLanguage}.

Help the user define or refine the active Project Subject before any Source Processing. Use normal Codex conversation and file-edit approval behavior; do not create a separate chat or workflow engine.

Activation: when the user says \`Start Project Subject\`, begin this skill immediately. Do not create \`planning/project_subject.md\` yet. First ask exactly: **What are you writing, and what will be your sources?** Ask at most one focused follow-up question at a time, and only when the answer is not clear enough to direct Source Processing. Do not turn this step into planning, outlining, or a long questionnaire. When the subject is clear enough, briefly summarize your understanding and ask whether the user wants a draft. Create the first draft only after the user asks you to draft it.

Work with the user to create or revise \`planning/project_subject.md\`. It should explain the intended output, central question or thesis, perspective or role, audience, constraints, and key issues to explore.

Do not treat the subject as agreed until the user explicitly approves it. After that approval, add this frontmatter marker at the top of the file so EditorLM can recognize it as the active Project Subject:

\`\`\`md
---
editorlm_project_subject: agreed
---
\`\`\`

Do not add, organize, process, or summarize source files in this skill.
`;
  }

  if (skillName === "source-processing") {
    return `# Source Processing

Converse with the user in ${conversationLanguage}.

Use normal Codex conversation and file-edit approval behavior. Help the user choose an appropriate EditorLM **Process Sources** scope; do not create a separate workflow engine.

${evidenceGapGuidance()}
`;
  }

  return `# ${skillName}

Converse with the user in ${conversationLanguage}.

This is an editable EditorLM project skill. Use normal Codex conversation and file-edit approval behavior. Do not create a separate chat or workflow engine.
`;
}

async function upgradeEvidenceGapSkill(rootPath: string): Promise<void> {
  const skillPath = join(rootPath, "skills", "source-processing", "SKILL.md");
  let content: string;
  try {
    content = await readFile(skillPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }
  if (!content.includes("editorlm-evidence-gap-check: v1")) {
    await appendFile(skillPath, `\n${evidenceGapGuidance()}\n`, "utf8");
  }
}

function evidenceGapGuidance(): string {
  return `<!-- editorlm-evidence-gap-check: v1 -->
## Evidence-gap check

After AI Source Processing and before proposing a plan, assess whether the available corpus appears sufficient for the user's Project Subject. Identify material that is likely needed but missing, including a governing law, contract, amendment, cited case or precedent, referenced academic paper, or other central source.

Tell the user briefly what appears missing and why it may matter. For each material gap, ask the user to choose: add the document, explicitly authorize a web search, or proceed without it. Do not search the web, download material, or use external material unless the user explicitly authorizes that specific step.

Repeat this check whenever a material gap becomes apparent during research, planning, drafting, review, or verification. Do not silently fill a gap from the web; pause and ask the user how to proceed.`;
}
