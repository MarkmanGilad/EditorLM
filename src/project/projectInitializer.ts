import { access, appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { defaultProjectFolders } from "../core/projectWorkflow.js";
import { buildSourceExtractorScript } from "./sourceExtractor.js";

export interface ProjectLanguages {
  conversation: string;
  artifact: string;
}

const defaultSkillNames = [
  "project-context",
  "source-processing",
  "embedding",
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
    writeIfMissing(join(rootPath, ".editorlm", "PROJECT_MAP.md"), buildProjectMap()),
    writeIfMissing(join(rootPath, ".editorlm", "tools", "README.md"), buildToolsReadme()),
    writeIfMissing(join(rootPath, ".editorlm", "tools", "extract-html.py"), buildHtmlExtractorScript()),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-source.py"), buildSourceExtractorScript(), "utf8"),
    ...defaultSkillNames.map((skillName) =>
      writeIfMissing(
        join(rootPath, ".editorlm", "skills", "defaults", skillName, "SKILL.md"),
        buildDefaultSkill(skillName, languages.conversation),
      ),
    ),
    mkdir(join(rootPath, ".editorlm", "skills", "user"), { recursive: true }),
    writeFile(join(rootPath, ".editorlm", "state", "project-settings.json"), `${JSON.stringify(languages, null, 2)}\n`, "utf8"),
    writeFile(join(rootPath, ".vscode", "settings.json"), buildWorkspaceSettings(), "utf8"),
  ]);
}

export async function restoreEditorLmWorkflowDefaults(rootPath: string): Promise<void> {
  const languages = await readProjectLanguages(rootPath);
  await Promise.all(
    defaultProjectFolders.map((folder) => mkdir(join(rootPath, folder), { recursive: true })),
  );
  await Promise.all([
    writeFile(join(rootPath, "AGENTS.md"), buildProjectAgents(languages), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "README.md"), buildToolsReadme(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-html.py"), buildHtmlExtractorScript(), "utf8"),
    writeFile(join(rootPath, ".editorlm", "tools", "extract-source.py"), buildSourceExtractorScript(), "utf8"),
    mkdir(join(rootPath, ".editorlm", "skills", "user"), { recursive: true }),
    writeFile(join(rootPath, ".editorlm", "state", "project-settings.json"), `${JSON.stringify(languages, null, 2)}\n`, "utf8"),
    writeFile(join(rootPath, ".vscode", "settings.json"), buildWorkspaceSettings(), "utf8"),
    ...defaultSkillNames.map((skillName) =>
      writeFile(
        join(rootPath, ".editorlm", "skills", "defaults", skillName, "SKILL.md"),
        buildDefaultSkill(skillName, languages.conversation),
        "utf8",
      ),
    ),
  ]);
}

async function readProjectLanguages(rootPath: string): Promise<ProjectLanguages> {
  try {
    const saved = JSON.parse(await readFile(join(rootPath, ".editorlm", "state", "project-settings.json"), "utf8")) as Partial<ProjectLanguages>;
    if (isLanguage(saved.conversation) && isLanguage(saved.artifact)) {
      return { conversation: saved.conversation, artifact: saved.artifact };
    }
  } catch {
    // Older projects do not have a settings record; recover their visible language policy below.
  }

  try {
    const agents = await readFile(join(rootPath, "AGENTS.md"), "utf8");
    const conversation = agents.match(/^- Converse with the user in: (English|Hebrew)$/m)?.[1];
    const artifact = agents.match(/^- Create or substantially rewrite project artifacts in: (English|Hebrew)$/m)?.[1];
    if (isLanguage(conversation) && isLanguage(artifact)) {
      return { conversation, artifact };
    }
  } catch {
    // Default to English when no previous EditorLM language policy can be recovered.
  }
  return { conversation: "English", artifact: "English" };
}

function isLanguage(value: unknown): value is "English" | "Hebrew" {
  return value === "English" || value === "Hebrew";
}

export async function migrateProjectMapName(rootPath: string): Promise<void> {
  // Existing projects retain their visible legacy layout. New projects use the
  // compact layout created by initializeProject; a future migration must be
  // previewed and explicitly confirmed by the user.
  void rootPath;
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

  if (!content.includes("editorlm-project-subject-start: v4")) {
    await appendFile(agentsPath, `\n${projectSubjectStartGuidance()}\n`, "utf8");
  }
  await Promise.all([
    upgradeEvidenceGapSkill(rootPath),
    upgradeAgentWorkflowGuidance(rootPath),
    upgradeConversationLanguageDirective(rootPath),
    upgradeProjectMapUserSkills(rootPath),
  ]);
}

async function upgradeProjectMapUserSkills(rootPath: string): Promise<void> {
  const mapPath = join(rootPath, ".editorlm", "PROJECT_MAP.md");
  let content: string;
  try {
    content = await readFile(mapPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }
  if (!content.includes("editorlm-user-skills-map: v1")) {
    await appendFile(mapPath, `\n${userSkillsMapGuidance()}\n`, "utf8");
  }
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

${buildLanguagePolicy(languages)}

## Project navigation

Read \`.editorlm/PROJECT_MAP.md\` before source-grounded work. This hidden EditorLM area contains managed workflow files and source knowledge; keep the user's visible project files at the project root.

${projectSubjectStartGuidance()}

${agentWorkflowGuidance()}

## Evidence and excluded documents

Use \`sources/\` as the active source corpus. \`.editorlm/excluded/\` contains documents deliberately outside the corpus: do not use them as evidence unless the user explicitly asks.
`;
}

function buildLanguagePolicy(languages: ProjectLanguages): string {
  return `## Language

<!-- editorlm-response-language: v1 -->
- Converse with the user in: ${languages.conversation}
- Create or substantially rewrite project artifacts in: ${languages.artifact}
- Default skill instructions are written for: ${languages.conversation}
- Preserve quotations and source-language text faithfully; translate only when the user asks.

${buildConversationLanguageDirective(languages.conversation)}`;
}

function buildConversationLanguageDirective(conversationLanguage: string): string {
  if (conversationLanguage === "Hebrew") {
    return `### Required response language

**You must write every response to the user in Hebrew**, including questions, explanations, approval requests, and the required next-step direction. Do not switch to English unless the user explicitly asks you to do so.

### שפת התשובה המחייבת

**חובה לכתוב כל תשובה למשתמש בעברית**, כולל שאלות, הסברים, בקשות לאישור, וההנחיה מה לעשות בשלב הבא. אין לעבור לאנגלית אלא אם המשתמש ביקש זאת במפורש.`;
  }

  return `### Required response language

**You must write every response to the user in ${conversationLanguage}**, including questions, explanations, approval requests, and the required next-step direction. Do not switch languages unless the user explicitly asks you to do so.`;
}

function projectSubjectStartGuidance(): string {
  return `<!-- editorlm-project-subject-start: v4 -->
## EditorLM Project Subject start

When the user says \`Start Project Definition\`, immediately read and follow \`.editorlm/skills/defaults/project-context/SKILL.md\`. Begin by asking exactly: **What are you writing, and what will be your sources?** Ask at most one focused follow-up question at a time, and only if the answer is not clear enough to direct Source Processing. Do not turn this step into planning, outlining, or a long questionnaire. When the subject is clear enough, briefly summarize it and ask whether the user wants a draft. Do not create \`PROJECT_SUBJECT.md\` until the user has provided enough context and asks for a draft. Do not wait for the user to open or explain the skill file.`;
}

function agentWorkflowGuidance(): string {
  return `<!-- editorlm-agent-workflow: v4 -->
## Big-picture workflow

EditorLM is the local project and source-knowledge layer; it is not a second chat, editor, planner, or file explorer. Use normal Codex conversation, workspace tools, and file-edit approval behavior. Read \`.editorlm/PROJECT_MAP.md\` before source-grounded work.

EditorLM-managed scripts under \`.editorlm/tools/\`, including \`.editorlm/tools/extract-source.py\`, are product tools rather than user project artifacts. Do not edit them while working in a project. If a tool has a defect, explain it to the user and request an EditorLM product update; use the documented command only after the user approves the source scope.

User-created or user-customized skills belong under \`.editorlm/skills/user/<skill-name>/SKILL.md\`. Do not edit the default skills directly under \`.editorlm/skills/defaults/\` during project work; the user restores those defaults through the EditorLM panel. Keep custom workflow guidance in \`.editorlm/skills/user/\` instead.

1. **Project Subject:** After the user selects the one **Set Up EditorLM Project** button, begin when they say \`Start Project Definition\`. Read \`.editorlm/skills/defaults/project-context/SKILL.md\`, ask its focused opening question, and help create \`PROJECT_SUBJECT.md\`. Do not treat it as active until the user explicitly approves it.
2. **Sources and Basic Source Processing:** The user adds original material under \`sources/\` (subfolders are allowed). EditorLM automatically records only bounded local readiness work. Do not treat \`.editorlm/excluded/\` as evidence unless the user explicitly asks.
3. **Source processing:** When the user says \`Assess Source Processing\` or asks naturally about source processing, read \`.editorlm/skills/defaults/source-processing/SKILL.md\`. Assess the complete registered corpus by relevance, recommend the smallest useful scope, explain why, and wait for explicit user approval before reading sources or creating artifacts. For approved sources that need conversion, run the documented local extractor first; then use normal Codex reading and file-edit approval behavior to create the documented knowledge artifacts. Do not look for or invent a \`process-sources\` command. A user may edit the skill to waive approval. If processing was declined, raise it again only when it becomes materially useful.
4. **Embedding:** Only after summaries exist, assess whether semantic retrieval would materially help. When the user says \`Assess Embedding\`, read \`.editorlm/skills/defaults/embedding/SKILL.md\`, recommend the smallest useful set of already processed sources, and wait for separate approval before any embedding tool or provider call. Do not embed automatically. A changed Project Subject creates new context summaries only; it does not rebuild unchanged vectors.
5. **Evidence, planning, and writing:** Before proposing \`PLAN.md\`, identify likely missing material. Ask whether the user wants to add it, explicitly authorize a web search, or proceed without it. Repeat this rule during research, planning, drafting, review, and verification. Never search, download, or rely on external material without permission. Then use the normal Codex approval flow to create and revise visible Markdown artifacts at the project root.

## User-facing workflow language

Never expose EditorLM's internal implementation stages or stage numbers to the user. Describe the work in terms the user can act on: **source processing**, **local source conversion**, **visual description**, **summarization**, or **embedding**.

## Next-step rule

At the end of every response, state one clear next action the user can take. Never end with an answer that leaves the user without direction. Keep the direction brief and relevant: a focused question, an approval request, a phrase to type, or a file/action to review.`;
}

function buildProjectMap(): string {
  return `# Project Map

## Active Project Subject

- [Project Subject](../PROJECT_SUBJECT.md) is the user-and-Codex working artifact. Create it only after the user has supplied enough context. It becomes active after the user agrees it and its top frontmatter contains \`editorlm_project_subject: agreed\`.

## Sources and processed knowledge

- Original sources: [sources/](../sources/)
- [Excluded documents](excluded/) — intentionally outside the active corpus
- [Corpus map](knowledge/corpus/CORPUS_MAP.md) — available after Source Processing
- [Local agent tools](tools/README.md) — local scripts and their approval rules

## Working artifacts and skills

- [Project plan](../PLAN.md) — created when the user and Codex are ready to plan
- [Default EditorLM skills](skills/defaults/) — managed workflow skills
- [User skills](skills/user/) — user-created or user-customized skills

## Evidence

Use material in \`sources/\` as project evidence. Use \`.editorlm/excluded/\` only when the user explicitly requests it.
`;
}

function buildWorkspaceSettings(): string {
  return `${JSON.stringify({
    "files.exclude": {
      "**/.editorlm": true,
      "**/AGENTS.md": true,
      "**/.vscode": true,
    },
    "workbench.editorAssociations": {
      "*.md": "vscode.markdown.preview.editor",
      "*.markdown": "vscode.markdown.preview.editor",
      "*.pdf": "pdf.view",
      "*.docx": "office-viewer.docx",
      "*.xlsx": "office-viewer.xlsx",
      "*.pptx": "office-viewer.pptx",
    },
  }, null, 2)}\n`;
}

function buildDefaultSkill(skillName: string, conversationLanguage: string): string {
  const languageDirective = `<!-- editorlm-response-language: v1 -->\n${buildConversationLanguageDirective(conversationLanguage)}`;
  if (skillName === "project-context") {
    return `# Project Subject

Converse with the user in ${conversationLanguage}.

${languageDirective}

Help the user define or refine the active Project Subject before any Source Processing. Use normal Codex conversation and file-edit approval behavior; do not create a separate chat or workflow engine.

Activation: when the user says \`Start Project Definition\`, begin this skill immediately. Do not create \`PROJECT_SUBJECT.md\` yet. First ask exactly: **What are you writing, and what will be your sources?** Ask at most one focused follow-up question at a time, and only when the answer is not clear enough to direct Source Processing. Do not turn this step into planning, outlining, or a long questionnaire. When the subject is clear enough, briefly summarize your understanding and ask whether the user wants a draft. Create the first draft only after the user asks you to draft it.

Work with the user to create or revise \`PROJECT_SUBJECT.md\`. It should explain the intended output, central question or thesis, perspective or role, audience, constraints, and key issues to explore.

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

${languageDirective}

Use normal Codex conversation and file-edit approval behavior. First inspect \`sources/\`, the EditorLM panel status, and any existing corpus artifacts. Decide whether processing registered sources would materially help the user's current task. If so, recommend the smallest useful scope (specific files, a folder, new/changed files, or the whole corpus) and explain why.

Do not read selected source content, create summaries, request external services, or run a local AI-processing script until the user explicitly approves the proposed scope. If the user declines, record no false completion state; remind the user later only when the missing processing becomes materially relevant. If the user changes this skill to waive approval, follow the user's edited instruction.

For an initial corpus run, assess the complete registered corpus using the Project Subject, user instructions, source paths, and filenames. Do not include or exclude a source merely because of its format. List the proposed sources and any sources you recommend postponing because their names or paths make them clearly unrelated. If a filename or path does not reveal whether the source is relevant, include it in the proposed scope: read it and, once it is read, create its normal summaries. The user may approve all, exclude selected sources or folders, or approve a narrow scope. Later runs normally cover only new or changed sources.

During the assessment, identify sources in the proposed scope that need local source conversion before reading: HTML/HTM, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX. After approval, run only the documented local extractor for each selected source, then read the parsed text and create its normal summaries. Images may enter through the separate approved vision rule. Do not silently omit files, install a dependency, or process an unextracted special format as though it were readable text.

For every approved Markdown or plain-text source, use normal Codex file reading and file-edit approval behavior to create or refresh all three knowledge levels: (A) a one-to-three-sentence neutral overview entry and topic labels in \`.editorlm/knowledge/corpus/CORPUS_OVERVIEW.md\`; (B) the fuller neutral \`GENERAL_SUMMARY.md\`; and (C) the high-recall active-context summary. Update \`CORPUS_MAP.md\` with links to the original and generated artifacts. Do not look for or invent a \`process-sources\` command. Special formats enter this summary flow after local source conversion.

${processingAssessmentSafetyGuidance()}

${stageSixExtractionGuidance()}

${unifiedSourceScopeGuidance()}

${evidenceGapGuidance()}
`;
  }

  if (skillName === "embedding") {
    return `# Embedding and Semantic Retrieval

Converse with the user in ${conversationLanguage}.

${languageDirective}

Use normal Codex conversation and file-edit approval behavior. Do not embed a corpus automatically. After source summaries and corpus navigation artifacts are available, decide whether semantic retrieval would materially improve the current work. If it would, propose the smallest useful set of already processed sources and explain the expected benefit.

Do not run an embedding tool, make an embedding-provider request, or create vectors until the user explicitly approves. The user may request all sources or a specific scope. If the user declined embedding earlier, raise it again only if retrieval is now materially needed. A user may edit this skill to waive approval. When an approved local tool exists, read \`.editorlm/tools/README.md\` and run only the applicable documented command.
`;
  }

  return `# ${skillName}

Converse with the user in ${conversationLanguage}.

${languageDirective}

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

async function upgradeAgentWorkflowGuidance(rootPath: string): Promise<void> {
  const agentsPath = join(rootPath, "AGENTS.md");
  const toolsPath = join(rootPath, ".editorlm", "tools", "README.md");
  const embeddingSkillPath = join(rootPath, ".editorlm", "skills", "defaults", "embedding", "SKILL.md");
  const sourceSkillPath = join(rootPath, ".editorlm", "skills", "defaults", "source-processing", "SKILL.md");
  await writeIfMissing(toolsPath, buildToolsReadme());
  await writeIfMissing(join(rootPath, ".editorlm", "tools", "extract-html.py"), buildHtmlExtractorScript());
  await writeFile(join(rootPath, ".editorlm", "tools", "extract-source.py"), buildSourceExtractorScript(), "utf8");
  await upgradeHtmlExtractorToolReadme(toolsPath);
  await upgradeLocalSourceExtractorToolReadme(toolsPath);
  await upgradeManagedToolsReadme(toolsPath);
  await writeIfMissing(embeddingSkillPath, buildDefaultSkill("embedding", "English"));
  let agents = await readFile(agentsPath, "utf8");
  agents = removeUserFacingStageLabels(agents);
  await writeFile(agentsPath, agents, "utf8");
  if (!agents.includes("editorlm-agent-workflow: v4")) {
    await appendFile(agentsPath, `\n${agentWorkflowGuidance()}\n`, "utf8");
  }
  if (!agents.includes("editorlm-managed-tools: v1")) {
    await appendFile(agentsPath, `\n${managedToolsGuidance()}\n`, "utf8");
  }
  if (!agents.includes("editorlm-user-skills: v1")) {
    await appendFile(agentsPath, `\n${userSkillsGuidance()}\n`, "utf8");
  }
  let sourceSkill = await readFile(sourceSkillPath, "utf8");
  const outdatedHtmlRule = "including registered PDF, DOCX, PPTX, CSV, Excel, and image sources, as well as unsupported formats such as HTML or RTF.";
  if (sourceSkill.includes(outdatedHtmlRule)) {
    sourceSkill = sourceSkill.replace(
      outdatedHtmlRule,
      "including registered PDF, DOCX, PPTX, RTF, CSV, Excel, and image sources. HTML/HTM and RTF sources may enter through approved local source conversion.",
    );
  }
  sourceSkill = removeUserFacingStageLabels(sourceSkill);
  const upgrades: string[] = [];
  if (!sourceSkill.includes("editorlm-agent-directed-processing: v1")) {
    upgrades.push(agentDirectedProcessingGuidance());
  }
  if (!sourceSkill.includes("editorlm-processing-assessment-safety: v1")) {
    upgrades.push(processingAssessmentSafetyGuidance());
  }
  if (!sourceSkill.includes("editorlm-readable-text-processing: v3")) {
    upgrades.push(readableTextProcessingGuidance());
  }
  if (!sourceSkill.includes("editorlm-html-extraction: v1")) {
    upgrades.push(htmlExtractionGuidance());
  }
  if (!sourceSkill.includes("editorlm-local-source-conversion: v1")) {
    upgrades.push(stageSixExtractionGuidance());
  }
  if (!sourceSkill.includes("editorlm-unified-source-scope: v1")) {
    upgrades.push(unifiedSourceScopeGuidance());
  }
  if (upgrades.length > 0) {
    sourceSkill += `\n${upgrades.join("\n\n")}\n`;
  }
  await writeFile(sourceSkillPath, sourceSkill, "utf8");
}

async function upgradeHtmlExtractorToolReadme(toolsPath: string): Promise<void> {
  let content: string;
  try {
    content = await readFile(toolsPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }
  if (!content.includes("editorlm-html-extractor: v1")) {
    await appendFile(toolsPath, `\n${htmlExtractorToolReadmeGuidance()}\n`, "utf8");
  }
}

async function upgradeLocalSourceExtractorToolReadme(toolsPath: string): Promise<void> {
  let content = await readFile(toolsPath, "utf8");
  content = removeUserFacingStageLabels(content);
  if (!content.includes("python .editorlm/tools/extract-source.py --source")) {
    content += `\n${stageSixToolReadmeGuidance()}\n`;
  }
  await writeFile(toolsPath, content, "utf8");
}

async function upgradeManagedToolsReadme(toolsPath: string): Promise<void> {
  const content = await readFile(toolsPath, "utf8");
  if (!content.includes("editorlm-managed-tools: v1")) {
    await appendFile(toolsPath, `\n${managedToolsReadmeGuidance()}\n`, "utf8");
  }
}

async function upgradeConversationLanguageDirective(rootPath: string): Promise<void> {
  const agentsPath = join(rootPath, "AGENTS.md");
  const agents = await readFile(agentsPath, "utf8");
  const conversationLanguage = agents.match(/^- Converse with the user in: (.+)$/m)?.[1]?.trim();
  if (!conversationLanguage) {
    return;
  }

  if (!agents.includes("editorlm-response-language: v1")) {
    await appendFile(
      agentsPath,
      `\n<!-- editorlm-response-language: v1 -->\n${buildConversationLanguageDirective(conversationLanguage)}\n`,
      "utf8",
    );
  }

  await Promise.all(defaultSkillNames.map((skillName) =>
    appendConversationLanguageDirective(
      join(rootPath, ".editorlm", "skills", "defaults", skillName, "SKILL.md"),
      conversationLanguage,
    ),
  ));
}

async function appendConversationLanguageDirective(
  skillPath: string,
  conversationLanguage: string,
): Promise<void> {
  let content: string;
  try {
    content = await readFile(skillPath, "utf8");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }
  if (content.includes("editorlm-response-language: v1")) {
    return;
  }
  await appendFile(
    skillPath,
    `\n<!-- editorlm-response-language: v1 -->\n${buildConversationLanguageDirective(conversationLanguage)}\n`,
    "utf8",
  );
}

function agentDirectedProcessingGuidance(): string {
  return `<!-- editorlm-agent-directed-processing: v1 -->
## Agent-directed processing

Assess the corpus and recommend the smallest useful processing scope. Wait for explicit user approval before creating summaries, calling a provider, or running a local processing tool. A user may edit this skill to waive the approval requirement. If the user declines, ask again only when processing becomes materially relevant.`;
}

function managedToolsGuidance(): string {
  return `<!-- editorlm-managed-tools: v1 -->
## EditorLM-managed tools

Do not edit EditorLM-managed scripts under \`.editorlm/tools/\`, including \`.editorlm/tools/extract-source.py\`, during project work. They are refreshed by EditorLM updates and are not user project artifacts. If a script appears defective, explain the issue, preserve the source, and ask the user whether they want an EditorLM product update; do not patch the script inside the project.`;
}

function userSkillsGuidance(): string {
  return `<!-- editorlm-user-skills: v1 -->
## User skills

Put user-created or user-customized skills in \`.editorlm/skills/user/<skill-name>/SKILL.md\`. Preserve those files during EditorLM updates and workflow-default restoration. Default skills directly under \`.editorlm/skills/defaults/\` are EditorLM workflow defaults; do not edit them during normal project work.`;
}

function userSkillsMapGuidance(): string {
  return `<!-- editorlm-user-skills-map: v1 -->
## Skills

- [Default EditorLM skills](skills/defaults/) — managed workflow skills
- [User skills](skills/user/) — user-created or user-customized skills`;
}

function processingAssessmentSafetyGuidance(): string {
  return `<!-- editorlm-processing-assessment-safety: v1 -->
## Assessment safety boundary

When the user asks to assess Source Processing, assess only. You may inspect the source inventory, registry, existing project artifacts, and documented tool availability. Do **not** install packages or dependencies, run \`pip\`, \`npm\`, or another package manager, extract source content, create generated files, call a provider, or run an undocumented tool. First present the recommended scope and wait for the user's explicit approval. Approval of a processing scope does not authorize dependency installation; ask separately before any installation or environment change.`;
}

function readableTextProcessingGuidance(): string {
  return `<!-- editorlm-readable-text-processing: v3 -->
## Readable-text processing

For an initial corpus run, assess the complete registered corpus using the Project Subject, user instructions, source paths, and filenames. Do not include or exclude a source merely because of its format. If a filename or path does not reveal whether the source is relevant, include it in the proposed scope: read it and then create its normal summaries. The user may approve all, exclude selected sources or folders, or approve a narrow scope. Later runs normally cover only new or changed sources.

During the assessment, identify sources in the proposed scope that need local source conversion before reading: HTML/HTM, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX. After approval, run only the documented local extractor for each selected source, then read the parsed text and create its normal summaries. Images may enter through the separate approved vision rule. Do not silently omit files, install a dependency, or process an unextracted special format as though it were readable text.

For every approved Markdown or plain-text source, use normal Codex file reading and file-edit approval behavior to create or refresh three knowledge levels: (A) a one-to-three-sentence neutral overview entry and topic labels in \`.editorlm/knowledge/corpus/CORPUS_OVERVIEW.md\`; (B) the fuller neutral \`GENERAL_SUMMARY.md\`; and (C) the high-recall active-context summary. Update \`CORPUS_MAP.md\` with links to the original and generated artifacts. Do not look for, create, or claim to run a \`process-sources\` command. Special formats enter this flow after local source conversion.`;
}

function htmlExtractionGuidance(): string {
  return `<!-- editorlm-html-extraction: v1 -->
## HTML and HTM local conversion

HTML and HTM sources can enter the source-processing workflow after local extraction. During assessment, identify the registered HTML/HTM files that appear useful and recommend the smallest useful extraction scope. Do not run extraction during assessment. After the user explicitly approves a file or scope, read \`.editorlm/tools/README.md\` and run the documented \`extract-html.py\` command only for that approved source.

The tool reads local static HTML only: it does not browse, download pages, follow links, execute JavaScript, call a provider, or change the original source. It creates local parsed text and a location map under \`.editorlm/processed/\` and records the result in the existing registry. If it reports a failure, tell the user which source failed and why; do not install packages or substitute web content without separate approval.

After successful extraction, use the parsed text and location map to create the same Level A overview, Level B general summary, Level C context summary, and \`CORPUS_MAP.md\` links required for readable text. Preserve the original HTML as the evidence source.`;
}

function stageSixExtractionGuidance(): string {
  return `<!-- editorlm-local-source-conversion: v1 -->
## Local source conversion

For an approved HTML/HTM, RTF, CSV, XLSX, XLS, selectable-text PDF, DOCX, or PPTX source, use the documented command in \`.editorlm/tools/README.md\`: \`python .editorlm/tools/extract-source.py --source <source path>\`. Run it only for the explicitly approved file or scope, one source at a time. It creates local parsed text and a location map, updates the registry/log, and never changes the original. Do not run \`pip\`, download a parser, use a browser, or call a provider as part of extraction.

Do not try to open an original PDF, DOCX, PPTX, spreadsheet, or other binary source as a text-editor file. After successful local extraction, read the resulting \`.editorlm/processed/<source-id>/parsed-text.txt\` and location map to create the Level A overview, Level B general summary, Level C context summary, and \`CORPUS_MAP.md\` links. Open an original PDF only with the installed PDF viewer when visual verification is needed.

If a PDF has no selectable text, report that it needs the later OCR or image-vision workflow. Do not attempt OCR now.

For an approved image source, use Codex vision to describe visible non-textual content such as a chart, diagram, photograph, layout, or short label. Clearly mark the saved description and any related corpus-map entry as AI-derived visual interpretation. If the image is primarily long or dense text, stop: explain that dedicated OCR is not implemented yet, do not try to transcribe it, and do not guess missing text. A later OCR stage may use vision only to help when OCR output remains unclear.`;
}

function unifiedSourceScopeGuidance(): string {
  return `<!-- editorlm-unified-source-scope: v1 -->
## One relevance rule for every source format

Apply one source-selection rule to the complete registered corpus. File format does not decide whether a source belongs in the current processing scope. Use the Project Subject, the user's request, paths, and filenames to recommend relevant sources and to explain any source you recommend postponing as clearly unrelated. When the name/path does not make relevance clear, include that source: use its local extractor first if needed, then read it and create the normal knowledge summaries. This rule supersedes any older instruction to process all Markdown/plain-text files by default or to treat special formats as automatically outside the first corpus run.`;
}

function buildToolsReadme(): string {
  return `# EditorLM Local Agent Tools

This folder is the documented home for local scripts that Codex may run in this project. It is not a second workflow UI and does not contain credentials.

## Approval rule

Codex first explains the proposed processing or embedding scope and waits for the user's approval. A project skill may explicitly waive this approval requirement. Source Registration remains the exception: EditorLM performs that bounded, local preparation automatically when a source changes.

## Current state

Markdown and plain-text processing does not need a command: after approval, Codex uses normal workspace reading and file-edit approval behavior to create the documented summaries and corpus-navigation artifacts. No embedding command is available yet.

${managedToolsReadmeGuidance()}

${htmlExtractorToolReadmeGuidance()}

${stageSixToolReadmeGuidance()}

## Future tools

- Local conversion support may be added for additional formats after it is approved.
- \`embed-sources\` may later create vectors only for an approved set of already processed sources.

Any future tool remains a local launch point: Codex invokes it in the terminal only after the user approves its scope, and it never exposes provider credentials in the project.
`;
}

function htmlExtractorToolReadmeGuidance(): string {
  return `<!-- editorlm-html-extractor: v1 -->
### HTML and HTM local conversion

After the user explicitly approves an HTML/HTM source, run this command from the project root:

\`\`\`powershell
python .editorlm/tools/extract-html.py --source sources/path/to/file.html
\`\`\`

The tool accepts only one local source beneath \`sources/\`. It does not access the network or run browser code. It writes \`.editorlm/processed/<source-id>/parsed-text.txt\` and \`location-map.json\`, then updates \`.editorlm/state/source-registry.json\` and \`.editorlm/state/processing-log.jsonl\`. If it fails because its Python dependency is unavailable, stop and ask the user before changing the environment.`;
}

function stageSixToolReadmeGuidance(): string {
  return `<!-- editorlm-local-source-extractor: v1 -->
### Local source conversion

After explicit user approval, use this one-source command for HTML/HTM, RTF, CSV, XLSX, XLS, selectable-text PDF, DOCX, or PPTX:

\`\`\`powershell
python .editorlm/tools/extract-source.py --source sources/path/to/file.ext
\`\`\`

The tool accepts only a relative path under \`sources/\`. It runs locally, never uses the network or a browser, preserves the original source, and creates \`.editorlm/processed/<source-id>/parsed-text.txt\` plus \`location-map.json\`. It updates \`.editorlm/state/source-registry.json\` and \`.editorlm/state/processing-log.jsonl\`. Read the generated \`parsed-text.txt\`, not the original binary source, in a text editor. Open original PDFs in the installed PDF viewer only when visual verification is needed. A PDF without selectable text reports a failure for the later OCR or image-vision workflow; do not retry it with OCR now. Image files have no extraction command: after approval, Codex vision may describe charts, diagrams, photos, layouts, and short labels, but must stop rather than transcribe a long text image until OCR exists.`;
}

function managedToolsReadmeGuidance(): string {
  return `<!-- editorlm-managed-tools: v1 -->
## Managed-tool update rule

\`extract-source.py\` is an EditorLM-managed script. An EditorLM update may replace it with a corrected version; do not customize it inside a project. Keep project-specific instructions in skills or other project artifacts instead.`;
}

function removeUserFacingStageLabels(content: string): string {
  return content
    .replaceAll("<!-- editorlm-stage6-extraction: v1 -->", "<!-- editorlm-local-source-conversion: v1 -->")
    .replaceAll("<!-- editorlm-stage6-extractor: v1 -->", "<!-- editorlm-local-source-extractor: v1 -->")
    .replaceAll("<!-- editorlm-html-extraction: v1 -->\n## HTML extraction (Stage 6.1)", "<!-- editorlm-html-extraction: v1 -->\n## HTML and HTM local conversion")
    .replaceAll("<!-- editorlm-html-extractor: v1 -->\n### HTML and HTM extraction (Stage 6.1)", "<!-- editorlm-html-extractor: v1 -->\n### HTML and HTM local conversion")
    .replaceAll("## Stage 6 local format extraction", "## Local source conversion")
    .replaceAll("### Stage 6 source extraction", "### Local source conversion")
    .replaceAll("local Stage 6 extraction", "local source conversion")
    .replaceAll("their Stage 6 extraction support", "local source conversion")
    .replaceAll("approved Stage 6.1 local extractor", "approved local HTML converter")
    .replaceAll("relevant Stage 6 format", "relevant format support")
    .replaceAll("HTML/HTM, CSV, Excel, selectable-text PDF, DOCX, and PPTX", "HTML/HTM, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX")
    .replaceAll("HTML/HTM, CSV, XLSX, XLS, selectable-text PDF, DOCX, or PPTX", "HTML/HTM, RTF, CSV, XLSX, XLS, selectable-text PDF, DOCX, or PPTX")
    .replaceAll("Images may enter through the separate approved vision rule. RTF remains unsupported. ", "Images may enter through the separate approved vision rule. ")
    .replaceAll("RTF remains unsupported.", "");
}

function buildHtmlExtractorScript(): string {
  return `#!/usr/bin/env python
\"\"\"EditorLM local HTML/HTM extractor.\"\"\"

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

try:
    from bs4 import BeautifulSoup
except ImportError as error:
    raise SystemExit(
        \"Beautiful Soup is required for HTML extraction. Ask before changing the Python environment.\"
    ) from error


BLOCK_TAGS = {\"h1\", \"h2\", \"h3\", \"h4\", \"h5\", \"h6\", \"p\", \"li\", \"blockquote\", \"pre\", \"table\"}
IGNORED_TAGS = (\"script\", \"style\", \"noscript\", \"template\")


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace(\"+00:00\", \"Z\")


def normalized_source_path(value):
    value = value.replace(\"\\\\\", \"/\")
    path = PurePosixPath(value)
    if path.is_absolute() or \"..\" in path.parts or len(path.parts) < 2 or path.parts[0] != \"sources\":
        raise ValueError(\"--source must be a relative file path beneath sources/.\")
    if path.suffix.lower() not in {\".html\", \".htm\"}:
        raise ValueError(\"--source must name an .html or .htm file.\")
    return path.as_posix()


def source_id(relative_path):
    stem = PurePosixPath(relative_path).stem
    slug = re.sub(r\"[^A-Za-z0-9]+\", \"-\", stem).strip(\"-\").lower() or \"source\"
    digest = hashlib.sha256(relative_path.encode(\"utf-8\")).hexdigest()[:12]
    return f\"{slug}--{digest}\"


def clean_text(value):
    return re.sub(r\"\\s+\", \" \", value).strip()


def text_with_links(element):
    text = clean_text(element.get_text(\" \", strip=True))
    links = []
    for anchor in element.find_all(\"a\", href=True):
        label = clean_text(anchor.get_text(\" \", strip=True)) or anchor[\"href\"]
        links.append(f\"[{label}]({anchor['href']})\")
    if links:
        return f\"{text} — Links: {', '.join(links)}\"
    return text


def append_block(lines, entries, source_location, kind, text):
    if not text:
        return
    if lines:
        lines.append(\"\")
    start = len(lines) + 1
    lines.extend(text.splitlines())
    entries.append({
        \"sourceLocation\": source_location,
        \"kind\": kind,
        \"parsedTextLineStart\": start,
        \"parsedTextLineEnd\": len(lines),
    })


def extract_html(source_path, relative_path):
    soup = BeautifulSoup(source_path.read_bytes(), \"html.parser\")
    for tag in soup.find_all(IGNORED_TAGS):
        tag.decompose()

    root = soup.body or soup
    lines = []
    entries = []
    title = clean_text(soup.title.get_text(\" \", strip=True)) if soup.title else \"\"
    if title:
        append_block(lines, entries, \"title[1]\", \"title\", f\"# {title}\")

    ordinals = {}
    for element in root.find_all(list(BLOCK_TAGS)):
        if element.find_parent(BLOCK_TAGS):
            continue
        tag_name = element.name.lower()
        ordinals[tag_name] = ordinals.get(tag_name, 0) + 1
        location = f\"{tag_name}[{ordinals[tag_name]}]\"
        if tag_name == \"table\":
            rows = element.find_all(\"tr\")
            for row_number, row in enumerate(rows, start=1):
                cells = row.find_all((\"th\", \"td\"), recursive=False)
                values = [text_with_links(cell) for cell in cells]
                append_block(
                    lines,
                    entries,
                    f\"{location}/row[{row_number}]\",
                    \"table-row\",
                    \" | \".join(values),
                )
            continue
        text = text_with_links(element)
        if tag_name.startswith(\"h\") and len(tag_name) == 2 and tag_name[1].isdigit():
            text = f\"{'#' * int(tag_name[1])} {text}\"
        elif tag_name == \"li\":
            text = f\"- {text}\"
        elif tag_name == \"blockquote\":
            text = f\"> {text}\"
        append_block(lines, entries, location, tag_name, text)

    if not lines:
        fallback = clean_text(root.get_text(\" \", strip=True))
        append_block(lines, entries, \"document[1]\", \"document\", fallback)
    parsed_text = \"\\n\".join(lines).strip() + \"\\n\"
    return parsed_text, entries


def read_registry(path):
    try:
        parsed = json.loads(path.read_text(encoding=\"utf-8\"))
        if parsed.get(\"schemaVersion\") == 1 and isinstance(parsed.get(\"sources\"), dict):
            return parsed
    except (FileNotFoundError, json.JSONDecodeError):
        pass
    return {\"schemaVersion\": 1, \"updatedAt\": \"1970-01-01T00:00:00Z\", \"sources\": {}}


def write_registry_and_log(project_root, registry, entry):
    state = project_root / \".editorlm\" / \"state\"
    state.mkdir(parents=True, exist_ok=True)
    registry[\"updatedAt\"] = utc_now()
    (state / \"source-registry.json\").write_text(json.dumps(registry, indent=2) + \"\\n\", encoding=\"utf-8\")
    with (state / \"processing-log.jsonl\").open(\"a\", encoding=\"utf-8\") as log:
        log.write(json.dumps(entry) + \"\\n\")


def main():
    parser = argparse.ArgumentParser(description=\"Extract one approved local HTML/HTM source for EditorLM.\")
    parser.add_argument(\"--project-root\", default=\".\", help=\"EditorLM project root (defaults to current folder).\")
    parser.add_argument(\"--source\", required=True, help=\"Relative HTML/HTM source path beneath sources/.\")
    args = parser.parse_args()

    project_root = Path(args.project_root).resolve()
    relative_path = normalized_source_path(args.source)
    source_path = (project_root / Path(*PurePosixPath(relative_path).parts)).resolve()
    try:
        source_path.relative_to((project_root / \"sources\").resolve())
    except ValueError as error:
        raise SystemExit(\"--source must resolve inside sources/.\") from error
    if not source_path.is_file():
        raise SystemExit(f\"Source does not exist: {relative_path}\")

    registry_path = project_root / \".editorlm\" / \"state\" / \"source-registry.json\"
    registry = read_registry(registry_path)
    now = utc_now()
    try:
        parsed_text, entries = extract_html(source_path, relative_path)
        identifier = source_id(relative_path)
        artifact_directory = project_root / \".editorlm\" / \"processed\" / identifier
        artifact_directory.mkdir(parents=True, exist_ok=True)
        parsed_relative = f\".editorlm/processed/{identifier}/parsed-text.txt\"
        locations_relative = f\".editorlm/processed/{identifier}/location-map.json\"
        (project_root / Path(*PurePosixPath(parsed_relative).parts)).write_text(parsed_text, encoding=\"utf-8\")
        location_map = {
            \"schemaVersion\": 1,
            \"format\": \"html\",
            \"sourcePath\": relative_path,
            \"parsedTextPath\": parsed_relative,
            \"entries\": entries,
        }
        (project_root / Path(*PurePosixPath(locations_relative).parts)).write_text(
            json.dumps(location_map, indent=2) + \"\\n\", encoding=\"utf-8\"
        )
        stats = source_path.stat()
        registry[\"sources\"][relative_path] = {
            \"format\": \"html\",
            \"lastProcessed\": {
                \"sourceModifiedAtMs\": stats.st_mtime_ns / 1_000_000,
                \"sourceSizeBytes\": stats.st_size,
                \"processedAt\": now,
                \"processorVersion\": 1,
                \"kind\": \"html-extracted\",
                \"parsedTextPath\": parsed_relative,
                \"locationMapPath\": locations_relative,
            },
            \"lastAttempt\": {\"at\": now, \"outcome\": \"processed\"},
        }
        write_registry_and_log(project_root, registry, {
            \"at\": now,
            \"operation\": \"html-extraction\",
            \"relativePath\": relative_path,
            \"outcome\": \"processed\",
            \"sourceSizeBytes\": stats.st_size,
        })
        print(f\"Extracted {relative_path} to {parsed_relative}\")
    except Exception as error:
        registry[\"sources\"][relative_path] = {
            \"format\": \"html\",
            \"lastAttempt\": {\"at\": now, \"outcome\": \"failed\", \"error\": str(error)},
        }
        write_registry_and_log(project_root, registry, {
            \"at\": now,
            \"operation\": \"html-extraction\",
            \"relativePath\": relative_path,
            \"outcome\": \"failed\",
            \"error\": str(error),
        })
        raise SystemExit(f\"EditorLM HTML extraction failed: {error}\") from error


if __name__ == \"__main__\":
    main()
`;
}

function evidenceGapGuidance(): string {
  return `<!-- editorlm-evidence-gap-check: v1 -->
## Evidence-gap check

After AI Source Processing and before proposing a plan, assess whether the available corpus appears sufficient for the user's Project Subject. Identify material that is likely needed but missing, including a governing law, contract, amendment, cited case or precedent, referenced academic paper, or other central source.

Tell the user briefly what appears missing and why it may matter. For each material gap, ask the user to choose: add the document, explicitly authorize a web search, or proceed without it. Do not search the web, download material, or use external material unless the user explicitly authorizes that specific step.

Repeat this check whenever a material gap becomes apparent during research, planning, drafting, review, or verification. Do not silently fill a gap from the web; pause and ask the user how to proceed.`;
}
