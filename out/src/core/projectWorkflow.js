"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.defaultProjectFolders = void 0;
exports.getProcessScopeOptions = getProcessScopeOptions;
exports.getWorkflowState = getWorkflowState;
exports.isProjectSubjectAgreed = isProjectSubjectAgreed;
exports.canProcessSources = canProcessSources;
exports.getPrimaryWorkflowAction = getPrimaryWorkflowAction;
exports.defaultProjectFolders = [
    "sources",
    "excluded",
    "knowledge",
    "planning",
    "draft",
    "skills",
    ".editorlm",
];
function getProcessScopeOptions() {
    return [
        {
            id: "new-or-changed",
            label: "New or changed sources",
            description: "Recommended default",
            detail: "Stage 1–4: preview only; no source processing is available yet.",
        },
        {
            id: "all",
            label: "All sources",
            description: "First full run or intentional rebuild",
            detail: "Stage 1–4: preview only; no source processing is available yet.",
        },
        {
            id: "folder",
            label: "A folder",
            description: "Process one part of the corpus",
            detail: "Stage 1–4: preview only; no source processing is available yet.",
        },
        {
            id: "selected-files",
            label: "Selected files",
            description: "Process particular documents or retries",
            detail: "Stage 1–4: preview only; no source processing is available yet.",
        },
    ];
}
function getWorkflowState(snapshot) {
    if (!snapshot.initialized) {
        return {
            nextStep: "initialize-project",
            message: "Initialize this folder as an EditorLM project.",
        };
    }
    if (snapshot.projectSubject === "agreed") {
        return {
            nextStep: "add-sources",
            message: "Add source documents to sources/ using Windows File Explorer or VS Code Explorer. Subfolders are supported.",
        };
    }
    if (snapshot.projectSubject === "draft") {
        return {
            nextStep: "define-subject",
            message: "Continue the Project Subject with Codex, then review and agree it.",
        };
    }
    return {
        nextStep: "define-subject",
        message: "In Codex, type Start Project Subject before processing sources.",
    };
}
function isProjectSubjectAgreed(markdown) {
    const frontmatter = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return Boolean(frontmatter && /^editorlm_project_subject:\s*agreed\s*$/im.test(frontmatter[1]));
}
function canProcessSources(snapshot) {
    return snapshot.initialized && snapshot.projectSubject === "agreed";
}
function getPrimaryWorkflowAction(snapshot) {
    if (!snapshot.initialized) {
        return { command: "editorlm.initializeProject", label: "Initialize EditorLM Project" };
    }
    return undefined;
}
