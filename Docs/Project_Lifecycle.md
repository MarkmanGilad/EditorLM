# EditorLM Project Lifecycle

## Contents

- [Purpose](#purpose)
- [Project states](#project-states)
- [EditorLM account access](#editorlm-account-access)
- [Initialize a project](#initialize-a-project)
- [Proactive guided workflow](#proactive-guided-workflow)
- [Project Subject](#project-subject)
- [Source Processing lifecycle](#source-processing-lifecycle)
- [Contexts and reprocessing](#contexts-and-reprocessing)
- [Local project layout](#local-project-layout)
- [Responsibilities](#responsibilities)
- [Acceptance criteria](#acceptance-criteria)

## Purpose

This lifecycle defines how a normal VS Code folder becomes an EditorLM project and how it remains usable as its sources, work contexts, and Markdown artifacts change. EditorLM proactively proposes the next appropriate workflow step instead of waiting for the user to discover it. It preserves user control: fast local Basic Source Processing is automatic, AI Source Processing is explicit, file moves are approved, and Codex/VS Code/Git retain their existing responsibilities.

## Project states

```text
Normal folder
    -> EditorLM account active
    -> Initialized project
    -> Context ready
    -> Sources ready
    -> Processed context
    -> Research and writing
```

- **Normal folder:** any folder opened in VS Code; EditorLM has not created project artifacts.
- **EditorLM account active:** the user has completed EditorLM passwordless sign-in and has an active beta invitation/allowance or later paid entitlement. No project data has been uploaded or created by this step.
- **Initialized project:** project layout, default skills, and `AGENTS.md` exist. Sources may still be absent or unprocessed.
- **Subject ready:** a Codex-created Project Subject is saved and selected to direct Source Processing.
- **Sources ready:** source files are present in `sources/` or its subfolders; EditorLM has automatically completed Basic Source Processing or shown a local failure/status.
- **Processed context:** Global Processing and Context Processing have completed for the selected scope.
- **Research and writing:** the user works with Codex; Source Processing can be rerun whenever sources or perspective change.

The states are not a forced linear workflow. A user can open an already processed project, ask Codex questions immediately, add sources later, or create another context for the same corpus.

For a new project, Stage 1 is complete when project setup is finished. Stage 2 is complete at **Subject ready**: the user has agreed and saved the Project Subject, normally `planning/project_subject.md`, and EditorLM has selected it. `docs/PROJECT_MAP.md` is created during Stage 1 as navigation setup; it is not itself the agreed Project Subject.

## EditorLM account access

Before EditorLM initializes a folder, creates default skills, or asks for project languages, the user creates or signs in to an EditorLM account. The account screen is the first EditorLM surface shown after installation.

During the invite-only beta, the user needs an active invitation and receives a free server-configured allowance. When payment is enabled later, the same screen can offer checkout or a customer portal; EditorLM does not collect card data. EditorLM account access is separate from the user's ChatGPT/Codex sign-in, and it stores no project documents, paths, summaries, vectors, or Codex conversations.

## Initialize a project

After the EditorLM account is active, the user selects **Set Up EditorLM Project** in the EditorLM panel. This is the panel's only workflow button; it opens the local setup choices. Until then, the panel shows account status and sign-in guidance instead of local setup choices.

### New or empty folder

Codex uses the available local initialization command to create the standard folders, default project skills, and project `AGENTS.md`. During initialization it asks for **conversation language** and **artifact language**; both default to English. It writes those choices into the generated project `AGENTS.md` language policy. Basic Source Processing begins automatically when the user adds supported sources. AI Source Processing does not begin until Codex recommends a scope and the user approves it.

### Existing folder

EditorLM scans files and proposes an organization plan. It may propose moving research material into `sources/`, deliberately out-of-corpus material into `excluded/`, existing Markdown plans into `planning/`, and existing Markdown drafts into `draft/`.

Before any file changes, the user sees a preview containing:

- each proposed move and its destination;
- files EditorLM could not classify confidently;
- missing folders and generated project files;
- optional Git setup and proposed `.gitignore` entries.

The user can approve, reject, or adjust each proposed move. Ambiguous files remain in place unless the user classifies them. EditorLM does not initialize Git, create commits, or alter existing Git configuration without explicit approval.

### Default project artifacts

Initialization creates or offers:

```text
sources/
excluded/
knowledge/
planning/
draft/
.editorlm/
AGENTS.md
docs/
  PROJECT_MAP.md
skills/
```

`skills/` contains editable Codex skill folders. The default order is `project-context`, `source-processing`, research, plan, draft, review, and verify. `project-context` is the first guided-workflow skill: Codex uses it with the user to create or refine the Project Subject, normally `planning/project_subject.md`. `source-processing` follows it: it helps the user decide which new, changed, stale, failed, or selected sources should be processed, then directs the user to EditorLM's existing **Process Sources** control. The `plan` skill creates `planning/plan.md`, containing the document outline and section structure; it may follow research or be used directly. The `verify` skill opens original material to check that each reference identifies the intended source and location and that it supports the nearby claim. Each initialized project receives its own copies of the default skills in the selected conversation language; non-English choices therefore receive translated default `SKILL.md` instructions. EditorLM supplies the templates but does not implement a separate skill runtime or editor. Users may create a skill with Codex, edit its `SKILL.md`, and reuse it by copying the complete skill folder into another project's `skills/` folder through normal VS Code Explorer operations.

Skills are ordinary files, not SQLite records. A future user-level “My Skills” library may add a file-copy convenience after Codex's supported user-level skill discovery is validated; it must not require a separate EditorLM skills database.

`docs/PROJECT_MAP.md` is the readable entry point for Codex. Root-level `AGENTS.md` directs Codex to read it for source-grounded work. It links the active Project Subject, `planning/plan.md` when available, `knowledge/corpus/CORPUS_MAP.md` when available, the generated-source-knowledge root, `planning/`, `draft/`, `sources/`, `excluded/`, and available `skills/`. It states that `excluded/` is outside the active corpus and must not be used as evidence unless the user explicitly requests it. It is navigation, not a second chat history or database.

## Proactive Guided Workflow

The guided workflow is proactive but never compulsory. The EditorLM panel identifies the next useful action and gives the user the exact short phrase to type in Codex; generated project `AGENTS.md` maps that phrase to the relevant project skill. The user may always dismiss it and use Codex freely.

1. **After initialization:** EditorLM tells the user to type **Start Project Definition** in Codex. Codex reads `skills/project-context/SKILL.md`, begins with the approved single question, and asks one focused follow-up at a time only if the subject is still unclear. It neither plans nor presents a questionnaire at this point, and creates a Project Subject draft only when the user explicitly requests one.
2. **After the context is agreed:** EditorLM asks the user to add source files through Windows or VS Code Explorer.
3. **When ready:** the user types **Assess Source Processing** in Codex or asks naturally about the corpus. Codex recommends the smallest useful scope and obtains explicit approval before any processing or provider use begins.
4. **After AI Source Processing completes:** Codex runs the evidence-gap check before proposing a plan. It identifies material likely needed but missing, explains why it may matter, and asks the user whether to add it, explicitly authorize a web search, or proceed without it.
5. **After the evidence-gap decision:** EditorLM initiates the plan step. Codex creates a proposed first draft of `planning/plan.md`, based on the selected context and processed sources, then asks the user to approve, revise, or reject it through Codex's normal edit-approval flow.
6. **After each approved milestone:** Codex suggests the next suitable skill—research, draft, review, or verify—without automatically writing artifacts or starting billable processing. Every Codex response ends with one clear next action for the user.

EditorLM may initiate prompts, suggestions, and open the relevant workflow surface. It must not silently process files, send material to providers, or apply file edits without the existing user confirmation and Codex approval boundaries.

The same evidence-gap rule continues during research, planning, drafting, review, and verification. If Codex discovers a material gap, it must ask before using the web or bringing external material into the project; it never searches, downloads, or relies on external material by itself.

## Project Subject

Before the first Source Processing run, the user and Codex create an editable Markdown Project Subject through their normal chat, skill, and file-writing workflow. The artifact normally begins at `planning/project_subject.md`, though the user may select another Markdown artifact. For the default path, Codex adds `editorlm_project_subject: agreed` to the Markdown frontmatter only after the user explicitly agrees; EditorLM uses that marker to recognize the active Project Subject.

The Project Subject can capture:

- intended output;
- central question, idea, or thesis;
- role or perspective;
- audience;
- constraints such as length, language, deadline, or source limitations;
- issues, claims, or questions to explore.

EditorLM does not ask the substantive questions itself or edit the artifact. It records the selected artifact path and version with the processing run. Codex helps the user develop the context through its existing conversation flow. The artifact may refine the language requirements set in `AGENTS.md` for this particular deliverable.

## Source Processing lifecycle

Users add or change source files through Windows or the standard VS Code Explorer. EditorLM automatically performs only local Basic Source Processing after the watcher settles, then marks the result ready, failed, or unsupported in the panel. Codex later recommends whether and which ready sources should receive AI Source Processing; it does not rebuild the unchanged corpus without the user's approval.

The **Process Sources** control requires two choices:

1. **Processing type**
   - Process new or changed sources
   - Refresh Global Processing
   - Run Context Processing
   - Rebuild all generated processing data

2. **Processing scope**
   - Full corpus
   - Selected folder
   - Selected source files

For the first run, a selected Project Subject is required. Source Processing records which source versions, context, processing type, and scope produced each result.

Processing reports queued, running, completed, and failed files. A user can inspect failures and retry only the failed files. It reports token usage when Codex or an embedding provider makes that information available.

## Contexts and reprocessing

A user can create a new context for the same source corpus—for example, a different thesis, audience, role, or side of a dispute.

Creating a new context:

- preserves the existing source files, chunks, embeddings, corpus map, and general summaries when the source versions are unchanged;
- asks Codex to create new context-directed summaries for the selected scope; it does not rebuild or adjust the RAG index;
- preserves previous context-directed summaries for comparison and reuse;
- never replaces or deletes previous context artifacts without explicit confirmation.

A source-file change invalidates only the generated information derived from that source. EditorLM marks the affected artifacts as out of date and offers the smallest appropriate Source Processing operation.

## Local project layout

```text
EditorLMProject/
├── sources/                       # User-owned source inputs
├── excluded/                      # User-managed documents intentionally outside the active corpus
├── knowledge/                     # Readable generated knowledge artifacts
│   ├── corpus/
│   │   └── CORPUS_MAP.md
│   └── documents/
│       └── <document_id>/
│           ├── GENERAL_SUMMARY.md
│           └── task_summaries/
│               └── <context_id>.md
├── planning/                      # User/Codex Markdown working documents
├── draft/                         # User/Codex Markdown working documents
├── skills/                        # Editable Codex skills
├── .editorlm/                     # Internal extracted text, index, mappings, logs
└── AGENTS.md                      # Project instructions for Codex
```

Git is optional. If enabled, `.editorlm/` is ignored by default unless the user chooses otherwise. `knowledge/`, working documents, skills, and `AGENTS.md` remain ordinary project files that the user may choose to version.

## Responsibilities

| Capability | Owner |
| --- | --- |
| Folder and file editing | VS Code and the user |
| Git status, history, commits, and reverts | Git and VS Code Source Control |
| Agent chat, threads, skills, file-edit proposals, and approvals | Codex in its existing VS Code extension |
| Project initialization, file-organization preview, Source Processing controls, semantic retrieval index, and knowledge artifacts | EditorLM |
| Text extraction and source-location capture | Codex's existing document, PDF, presentation, and workspace-tool capabilities, orchestrated by EditorLM |

## Acceptance criteria

- An empty folder can be initialized without starting Source Processing.
- An existing folder shows an approval preview before any file is moved or Git is initialized.
- A user can add sources through the normal file system and see them marked as new or changed.
- A user cannot start the first Source Processing run without a Codex-created, selected Project Subject.
- Initialization records independent conversation and artifact language choices in project `AGENTS.md`, with English as the default for each.
- The EditorLM panel proactively guides the user from context to source upload, explicit processing, proposed plan, and the next skill without processing or editing silently.
- A user can process the full corpus, a folder, or selected files.
- A second context produces separate context-directed summaries without re-embedding unchanged sources.
- A changed source marks only its dependent artifacts out of date.
- The project remains usable without Git; when Git is enabled, EditorLM does not replace the existing Git/VS Code version-control workflow.
