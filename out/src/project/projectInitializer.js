"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeProject = initializeProject;
exports.migrateProjectMapName = migrateProjectMapName;
exports.upgradeProjectSubjectStartGuidance = upgradeProjectSubjectStartGuidance;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const projectWorkflow_js_1 = require("../core/projectWorkflow.js");
const defaultSkillNames = [
    "project-context",
    "source-processing",
    "research",
    "plan",
    "draft",
    "review",
    "verify",
];
async function initializeProject(rootPath, languages) {
    await Promise.all(projectWorkflow_js_1.defaultProjectFolders.map((folder) => (0, promises_1.mkdir)((0, node_path_1.join)(rootPath, folder), { recursive: true })));
    await Promise.all([
        writeIfMissing((0, node_path_1.join)(rootPath, "AGENTS.md"), buildProjectAgents(languages)),
        writeIfMissing((0, node_path_1.join)(rootPath, "PROJECT_MAP.md"), buildProjectMap()),
        ...defaultSkillNames.map((skillName) => writeIfMissing((0, node_path_1.join)(rootPath, "skills", skillName, "SKILL.md"), buildDefaultSkill(skillName, languages.conversation))),
    ]);
}
async function migrateProjectMapName(rootPath) {
    const oldPath = (0, node_path_1.join)(rootPath, "PROJECT_CONTEXT.md");
    const newPath = (0, node_path_1.join)(rootPath, "PROJECT_MAP.md");
    if (await pathExists(newPath) || !await pathExists(oldPath)) {
        return;
    }
    await (0, promises_1.rename)(oldPath, newPath);
}
async function upgradeProjectSubjectStartGuidance(rootPath) {
    const agentsPath = (0, node_path_1.join)(rootPath, "AGENTS.md");
    let content;
    try {
        content = await (0, promises_1.readFile)(agentsPath, "utf8");
    }
    catch (error) {
        if (isNotFound(error)) {
            return;
        }
        throw error;
    }
    if (content.includes("editorlm-project-subject-start: v2")) {
        return;
    }
    await (0, promises_1.appendFile)(agentsPath, `\n${projectSubjectStartGuidance()}\n`, "utf8");
}
async function writeIfMissing(path, content) {
    await (0, promises_1.mkdir)((0, node_path_1.dirname)(path), { recursive: true });
    try {
        await (0, promises_1.writeFile)(path, content, { encoding: "utf8", flag: "wx" });
    }
    catch (error) {
        if (isAlreadyExists(error)) {
            return;
        }
        throw error;
    }
}
function isAlreadyExists(error) {
    return typeof error === "object" && error !== null && error.code === "EEXIST";
}
function isNotFound(error) {
    return typeof error === "object" && error !== null && error.code === "ENOENT";
}
async function pathExists(path) {
    try {
        await (0, promises_1.access)(path);
        return true;
    }
    catch {
        return false;
    }
}
function buildProjectAgents(languages) {
    return `# EditorLM Project Guide

## Language

- Converse with the user in: ${languages.conversation}
- Create or substantially rewrite project artifacts in: ${languages.artifact}
- Default skill instructions are written for: ${languages.conversation}
- Preserve quotations and source-language text faithfully; translate only when the user asks.

## Project navigation

Read \`PROJECT_MAP.md\` before source-grounded work.

${projectSubjectStartGuidance()}

## Evidence and excluded documents

Use \`sources/\` as the active source corpus. \`excluded/\` contains documents deliberately outside the corpus: do not use them as evidence unless the user explicitly asks.
`;
}
function projectSubjectStartGuidance() {
    return `<!-- editorlm-project-subject-start: v2 -->
## EditorLM Project Subject start

When the user says \`Start Project Subject\`, immediately read and follow \`skills/project-context/SKILL.md\`. Begin by asking exactly: **What are you writing, and what will be your sources?** Ask at most one focused follow-up question at a time, and only if the answer is not clear enough to direct Source Processing. Do not turn this step into planning, outlining, or a long questionnaire. When the subject is clear enough, briefly summarize it and ask whether the user wants a draft. Do not create \`planning/project_subject.md\` until the user has provided enough context and asks for a draft. Do not wait for the user to open or explain the skill file.`;
}
function buildProjectMap() {
    return `# Project Map

## Active Project Subject

- [Project Subject](planning/project_subject.md) is the user-and-Codex working artifact. Create it only after the user has supplied enough context. It becomes active after the user agrees it and its top frontmatter contains \`editorlm_project_subject: agreed\`.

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
function buildDefaultSkill(skillName, conversationLanguage) {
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
    return `# ${skillName}

Converse with the user in ${conversationLanguage}.

This is an editable EditorLM project skill. Use normal Codex conversation and file-edit approval behavior. Do not create a separate chat or workflow engine.
`;
}
