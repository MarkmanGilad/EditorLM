"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeProject = initializeProject;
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
        writeIfMissing((0, node_path_1.join)(rootPath, "PROJECT_CONTEXT.md"), buildProjectContext()),
        ...defaultSkillNames.map((skillName) => writeIfMissing((0, node_path_1.join)(rootPath, "skills", skillName, "SKILL.md"), buildDefaultSkill(skillName, languages.conversation))),
    ]);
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
function buildProjectAgents(languages) {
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
function buildProjectContext() {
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
function buildDefaultSkill(skillName, conversationLanguage) {
    return `# ${skillName}

Converse with the user in ${conversationLanguage}.

This is an editable EditorLM project skill. Use normal Codex conversation and file-edit approval behavior. Do not create a separate chat or workflow engine.
`;
}
