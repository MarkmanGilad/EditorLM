# EditorLM Project Lifecycle

## Contents

- [Purpose](#purpose)
- [Project states](#project-states)
- [EditorLM account access](#editorlm-account-access)
- [Initialize a project](#initialize-a-project)
- [Agent-led workflow](#agent-led-workflow)
- [Project Subject](#project-subject)
- [Source Processing lifecycle](#source-processing-lifecycle)
- [Contexts and reprocessing](#contexts-and-reprocessing)
- [Local project layout](#local-project-layout)
- [Responsibilities](#responsibilities)
- [Acceptance criteria](#acceptance-criteria)

## Purpose

This lifecycle defines how a normal VS Code folder becomes an EditorLM project and how it remains usable as its sources, work contexts, and Markdown artifacts change. The application initializes the environment and maintains account/file registration; Codex proactively explains the next appropriate workflow step from managed skills and canonical artifacts when the user asks. Fast local source registration is automatic, AI Source Processing is explicit, file moves are approved, and Codex/VS Code/Git retain their existing responsibilities.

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
- **Usage consent accepted:** the user has acknowledged ChatGPT-account usage and EditorLM token costs. This is required once per installation and does not authorize a future token purchase.
- **EditorLM account active:** the user has completed EditorLM passwordless sign-in and has an active beta invitation/allowance or later paid entitlement. No project data has been uploaded or created by this step.
- **Initialized project:** project layout, default skills, and `AGENTS.md` exist. Sources may still be absent or unprocessed.
- **Subject ready:** a compact Codex-created Project Subject is saved and explicitly approved to direct Source Processing.
- **Sources ready:** source files are present in `sources/` or its subfolders; EditorLM has automatically completed Basic Source Processing or shown a local failure/status.
- **Processed context:** Global Processing and Context Processing have completed for the selected scope.
- **Research and writing:** the user works with Codex; Source Processing can be rerun whenever sources or perspective change.

The states are not a forced linear workflow. A user can open an already processed project, ask Codex questions immediately, add sources later, or create another context for the same corpus.

For a new project, Stage 1 is complete when project setup is finished. Stage 2 is complete at **Subject ready**: the user has agreed and saved the compact root-level `PROJECT_SUBJECT.md`. `.editorlm/PROJECT_MAP.md` is created during Stage 1 as navigation setup; it is not itself the agreed Project Subject.

## EditorLM account access

Before EditorLM account sign-in or project setup, the user accepts the two usage acknowledgements. The Windows installer records them directly; a VSIX-only installation presents the same first-run gate. The user then creates or signs in to an EditorLM account.

During the invite-only beta, the user needs an active invitation and receives a free server-configured allowance. When payment is enabled later, the same screen can offer checkout or a customer portal; EditorLM does not collect card data. EditorLM account access is separate from the user's ChatGPT/Codex sign-in, and it stores no project documents, paths, summaries, vectors, or Codex conversations.

## Initialize a project

After the EditorLM account is active, the user selects **Set Up EditorLM Project** in the EditorLM panel. It opens the local setup choices. Until then, the panel shows account status and sign-in guidance instead of local setup choices. After initialization, the panel has no workflow or settings buttons.

### New or empty folder

Codex uses the available local initialization command to create the standard folders, default project skills, and project `AGENTS.md`. During initialization it asks for **conversation language** and **artifact language**; both default to English. It writes those choices into the generated project `AGENTS.md` language policy. Basic Source Processing begins automatically when the user adds supported sources. AI Source Processing does not begin until Codex recommends a scope and the user approves it.

### Existing folder

EditorLM scans files and proposes an organization plan. It may propose moving research material into `sources/`, deliberately out-of-corpus material into `excluded/`, existing Markdown plans into `planning/`, and existing Markdown drafts into `draft/`.

Before any file changes, the user sees a preview containing:

- each proposed move and its destination;
- files EditorLM could not classify confidently;
- missing folders and generated project files;
- the preserved root `.gitignore` with the mandatory `.editorlm/` local-state exclusion; other Git setup remains optional.

The user can approve, reject, or adjust each proposed move. Ambiguous files remain in place unless the user classifies them. EditorLM does not initialize Git, create commits, or alter existing Git configuration without explicit approval.

### Default project artifacts

Initialization creates:

```text
sources/
.editorlm/
  excluded/
  knowledge/corpus/
  processed/
  skills/defaults/
  skills/user/
  state/
  tools/
  PROJECT_MAP.md
  WORK_LOG.md
AGENTS.md
.vscode/
```

`.editorlm/skills/defaults/` contains EditorLM-managed Codex skill folders. The recommended writing order is Plan, Draft, combined Review and Verify, and Finalize; it is not compulsory. Codex recommends a skipped step once, then follows the user's choice without creating omitted artifacts. The task-specific body of each writing skill remains short and links shared rules instead of repeating them. `project-context` helps Codex distill the compact root-level `PROJECT_SUBJECT.md`; `source-processing` normally assesses the corpus and obtains scope approval, while a direct instruction to process one named existing source approves only that local scope. Fully processed sources are embedded automatically under the standing installation consent. The writing skills may start from a preserved file under `base/` and may use files under `examples/`; neither role becomes corpus evidence. The `finalize` skill creates and visually checks a requested DOCX or PPTX. User skills remain preserved during default refresh.

Skills are ordinary files, not SQLite records. A future user-level “My Skills” library may add a file-copy convenience after Codex's supported user-level skill discovery is validated; it must not require a separate EditorLM skills database.

`.editorlm/PROJECT_MAP.md` is the readable entry point for Codex. Root-level `AGENTS.md` directs Codex to read it for source-grounded work. It links root-level `PROJECT_SUBJECT.md` and `PLAN.md`, `sources/`, `.editorlm/excluded/`, the corpus map, work log, managed tools, and default and user skills. It states that `.editorlm/excluded/` is outside the active corpus and must not be used as evidence unless the user explicitly requests it. It is navigation, not a second chat history or database.

## Agent-led workflow

The agent-led workflow is proactive but never compulsory. The EditorLM panel says only **Ask the agent how to continue**. When the user asks naturally, Codex inspects the canonical project artifacts and recommends one clear next action. When the user requests a different action, Codex briefly recommends any skipped step, asks whether to follow it or proceed directly, and then respects the choice. An explicit request to skip the step needs no repeated question.

1. **After initialization:** The user asks Codex how to continue. Codex inspects registration and canonical project artifacts rather than relying on application stage detection.
2. **If sources are missing:** Codex asks the user to add the relevant files through Windows or VS Code Explorer; EditorLM registers them automatically.
3. **If sources exist and no subject is agreed:** Codex reads `.editorlm/skills/defaults/project-context/SKILL.md` and guides Project Definition. A proposal, assignment, brief, or other registered document may supply the subject through the skill's narrow document-led path.
4. **When Project Definition is agreed:** Codex assesses Source Processing, recommends the smallest useful scope, and obtains explicit approval before processing or provider use.
5. **After Source Processing:** Codex runs the evidence-gap check before proposing a plan. It asks whether to add missing material, explicitly authorize a web search, or proceed without it.
6. **After each approved milestone:** Codex suggests one next action—Plan, Draft, Review and Verify, or Finalize—without automatically writing artifacts. It never creates `PLAN.md` merely because the user requested a document. If the user chooses direct drafting or finalization, Codex proceeds within the stated scope and records unverified limitations. Every created or updated user-facing document is reported with both its file name and containing folder.

The application does not initiate workflow prompts, suggestions, or artifact views. Codex provides those directions from project skills and must not silently process files, use external material, or apply file edits outside the relevant approval boundary. EditorLM embedding and semantic-query calls use the standing installation consent and therefore need no repeated prompt.

The same evidence-gap rule continues during research, planning, drafting, review, and verification. If Codex discovers a material gap, it must ask before using the web or bringing external material into the project; it never searches, downloads, or relies on external material by itself.

## Project Subject

Before the first normal Source Processing run, the user and Codex create `PROJECT_SUBJECT.md` through their normal chat, skill, and file-writing workflow. After optional agreement frontmatter, its body is one prose paragraph of 3–5 complete sentences and no more than 120 words. It contains only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. It contains no headings, lists, sections, source summaries, background narrative, or detailed requirements.

The subject may be supplied partly or entirely by a registered source document. In that case, Codex reads or locally converts only the clearly requested or separately approved document scope and distills the minimum directional context; it does not reproduce the proposal or complete normal Source Processing. Codex adds `editorlm_project_subject: agreed` only after explicit agreement. Later skills use the compact subject without expanding it, while detailed requirements and decisions stay in original sources or move into `PLAN.md`.

## Source Processing lifecycle

Users add or change source files through Windows or the standard VS Code Explorer. EditorLM automatically performs only local source registration after the watcher settles, then updates concise registered, pending, failed, and unsupported counts in the panel. Codex later recommends whether and which sources should receive AI Source Processing; it does not rebuild the unchanged corpus without the user's approval.

For the normal first run, Codex recommends an approved Project Subject, assesses the registered corpus, proposes the smallest useful scope, and waits for approval. If the user instead instructs Codex to process one named existing source, Codex may process only that source after the shared skipped-step choice, without inspecting the broader corpus. Source Processing records which source versions, context, processing type, and scope produced each result.

For an exceptionally long approved source, byte size is only a preliminary warning. Codex uses recorded or locally measured readable-text metrics, inspects the table of contents, headings, location map, and selected ranges incrementally, and chooses coherent boundaries. It creates exact physical derived sections plus a document map before full reading or summarization, processes one section at a time, and synthesizes the document-level summaries from those section summaries. EditorLM does not implement a smart splitter, and the sections do not become separate registered sources.

Codex reports completed and failed work through the knowledge artifacts and its response. It documents failures, exclusions, or postponed sources before writing the corpus completion marker.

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
├── base/                          # Optional preserved starting documents; not evidence
├── examples/                      # Optional examples of the desired result; not evidence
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
├── deliverables/                  # Final DOCX/PPTX files created when requested
├── skills/                        # Editable Codex skills
├── .editorlm/                     # Internal extracted text, index, mappings, logs
└── AGENTS.md                      # Project instructions for Codex
```

`base/`, `examples/`, `draft/`, and `deliverables/` are created only when needed. All four are excluded from source registration and misplaced-source warnings.

Git is optional. Initialization preserves existing `.gitignore` rules and adds `.editorlm/` so internal normalized text, vectors, and state are not broadly staged by default. EditorLM does not initialize Git or untrack files already committed. User-facing working documents and `AGENTS.md` remain ordinary project files that the user may choose to version.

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
- A user cannot start normal corpus-wide or context-directed Source Processing without a Codex-created, selected Project Subject; narrow approved document reading used to define that subject is allowed.
- Initialization records independent conversation and artifact language choices in project `AGENTS.md`, with English as the default for each.
- The EditorLM panel remains limited to initialization, account/file-registration counts, and **Ask the agent how to continue**; Codex guides later work from managed skills and canonical artifacts.
- A user can process the full corpus, a folder, or selected files.
- A user can begin from a preserved base document and use separate output examples without either role entering Source Processing or semantic retrieval.
- A second context produces separate context-directed summaries without re-embedding unchanged sources.
- A changed source marks only its dependent artifacts out of date.
- The project remains usable without Git; when Git is enabled, EditorLM does not replace the existing Git/VS Code version-control workflow.
