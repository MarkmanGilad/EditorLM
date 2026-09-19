> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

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
    -> Processed source scope
    -> Research and writing
```

- **Normal folder:** any folder opened in VS Code; EditorLM has not created project artifacts.
- **Usage consent accepted:** the user has acknowledged ChatGPT-account usage and EditorLM token costs. This is required once per installation and does not authorize a future token purchase.
- **EditorLM account active:** the user has completed EditorLM passwordless sign-in and holds the free beta allowance (2,000,000 embedding tokens per verified account) or a later paid entitlement. No project data has been uploaded or created by this step.
- **Initialized project:** project layout, native EditorLM skill envelopes, and `AGENTS.md` exist. Sources may still be absent or unprocessed.
- **Subject ready:** a compact Codex-created Project Subject is saved and explicitly approved to direct Source Processing.
- **Sources ready:** source files are present in `sources/` or its subfolders; EditorLM has automatically completed Basic Source Processing or shown a local failure/status.
- **Processed source scope:** canonical processing, the registered summary policy, corpus update and automatic embedding have completed for the selected sources.
- **Research and writing:** the user works with Codex; Source Processing can be rerun whenever sources or perspective change.

The states are not a forced linear workflow. A user can open an already processed project, ask Codex questions immediately, add sources later, or create another context for the same corpus.

For a new project, Stage 1 is complete when project setup is finished. Stage 2 is complete at **Subject ready**: the user has reviewed the saved compact `work/PROJECT_SUBJECT.md`. `.editorlm/PROJECT_MAP.md` is created during Stage 1 as navigation setup; it is not itself the Project Subject.

## EditorLM account access

Before EditorLM account sign-in or project setup, the user accepts the two usage acknowledgements. The Windows installer records them directly; a VSIX-only installation presents the same first-run gate. The user then creates or signs in to an EditorLM account.

In the free beta any verified e-mail address may register from inside EditorLM and receives the server-configured 2,000,000-token allowance; exhausted users request more from My Account and the owner replenishes manually. When payment is enabled later, the same screen can offer checkout or a customer portal; EditorLM does not collect card data. EditorLM account access is separate from the user's ChatGPT/Codex sign-in, and it stores no project documents, paths, summaries, vectors, or Codex conversations.

## Initialize a project

After the EditorLM account is active, the setup page collects the interface language, the agent host(s) — Codex, Claude Code or both — any optional package and OCR languages, then a project folder through VS Code's native folder chooser; the selected components are installed and verified locally before setup completes ([Stage 21](../Implementation/21_Capability_Packages_and_Agent_Selection.md)). Until then, the panel shows account status and sign-in guidance. After initialization, the panel has no workflow buttons; its footer offers Settings (components and languages), Account and Help.

### New or empty folder

Codex uses the available local initialization command to create the standard folders, default project skills, and project `AGENTS.md`. During initialization it asks for **conversation language** and **artifact language**; both default to English. It writes those choices into the generated project `AGENTS.md` language policy. Basic Source Processing begins automatically when the user adds supported sources. AI Source Processing does not begin until Codex recommends a scope and the user approves it.

### Existing folder

EditorLM scans files and proposes an organization plan. It may propose moving research material into `sources/`, deliberately out-of-corpus material into `excluded/`, existing Markdown plans into `work/`, and existing Markdown drafts into `work/`.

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
work/
user Skills/
.agents/skills/editorlm-*/        # when Codex is selected
.claude/skills/editorlm-*/        # when Claude Code is selected
.editorlm/
  knowledge/corpus/
  processed/
  state/
  tools/
  PROJECT_MAP.md
  WORK_LOG.md
AGENTS.md                         # Codex router
CLAUDE.md                         # Claude Code router (when selected)
.vscode/
```

`.agents/skills/editorlm-*/` and `.claude/skills/editorlm-*/` contain EditorLM-managed native activation envelopes for the selected hosts. Each meaningful envelope calls `get_skill(name)` and receives the complete matching authenticated server instructions in one response; no complete managed body is stored in the project. When unresolved material prevents completion, Resolve Unclear Sources presents the affected pages or documents for a clearer original or qualified user transcription; completed sources are then embedded automatically. Evidence Review normally follows and creates `work/EVIDENCE_GAPS.md` only when the user requests that file, before handing off to Plan, Draft, combined Review and Verify, and Finalize. User skills remain local and preserved under `user Skills/`.

Native envelopes and user skills are ordinary files, not SQLite records. Complete EditorLM-managed bodies are versioned server files, not a local skills database. A future user-level “My Skills” library may add a file-copy convenience after Codex's supported user-level skill discovery is validated.

`.editorlm/PROJECT_MAP.md` is the readable entry point for Codex. Root-level `AGENTS.md` directs Codex to read it for source-grounded work. It links `work/PROJECT_SUBJECT.md` and `work/<document-id>.PLAN.md`, `sources/`, `sources/excluded/`, the corpus map, work log, managed tools, native EditorLM envelopes, and user skills. It states that `sources/excluded/` is outside the active corpus and must not be used as evidence unless the user explicitly requests it. It is navigation, not a second chat history or database.

## Agent-led workflow

The agent-led workflow is proactive but never compulsory. The EditorLM panel says only **Ask the agent how to continue**. When the user asks naturally, Codex inspects the canonical project artifacts and recommends one clear next action. When the user directly requests a different action, that request is the choice to proceed: Codex briefly notes any skipped recommendation and continues in the same response without another choice question.

1. **After initialization:** The user asks Codex how to continue. Codex inspects registration and canonical project artifacts rather than relying on application stage detection.
2. **If sources are missing:** Codex asks the user to add the relevant files through Windows or VS Code Explorer; EditorLM registers them automatically.
3. **If sources exist and no Project Subject file exists:** Codex activates `editorlm-project-subject`, loads its complete server body, and helps the user define it.
4. **When Project Definition is agreed:** Codex assesses Source Processing, recommends the smallest useful scope, and obtains explicit approval before processing or provider use.
5. **After Source Processing:** Codex runs the evidence-gap check before proposing a plan. It asks whether to add missing material, explicitly authorize a web search, or proceed without it.
6. **After each approved milestone:** Codex suggests one next action—Plan, Draft, Review and Verify, or Finalize—without automatically writing artifacts. It never creates `work/<document-id>.PLAN.md` merely because the user requested a document. If the user chooses direct drafting or finalization, Codex proceeds within the stated scope and records unverified limitations. Every created or updated user-facing document is reported with both its file name and containing folder.

The application does not initiate workflow prompts, suggestions, or artifact views. Codex provides those directions from project skills and must not silently process files, use external material, or apply file edits outside the relevant approval boundary. EditorLM embedding and semantic-query calls use the standing installation consent and therefore need no repeated prompt.

The same evidence-gap rule continues during research, planning, drafting, review, and verification. If Codex discovers a material gap, it must ask before using the web or bringing external material into the project; it never searches, downloads, or relies on external material by itself.

## Project Subject

Before the first normal Source Processing run, the user and Codex create `work/PROJECT_SUBJECT.md` through their normal chat, skill, and file-writing workflow. Its body is one prose paragraph of 3–5 complete sentences and no more than 120 words. It contains only the intended output, central question or thesis, relevant perspective or audience, and how sources should support the work. It contains no headings, lists, sections, source summaries, background narrative, or detailed requirements.

Later skills use the compact subject without expanding it, while detailed requirements and decisions stay in original sources or move into `work/<document-id>.PLAN.md`.

## Source Processing lifecycle

Users add or change source files through Windows or the standard VS Code Explorer. EditorLM automatically performs only local source registration after the watcher settles, then updates concise registered, pending, failed, and unsupported counts in the panel. Codex later recommends whether and which sources should receive AI Source Processing; it does not rebuild the unchanged corpus without the user's approval.

For the normal first run, Codex recommends an approved Project Subject, assesses the registered corpus, proposes the smallest useful scope, and waits for approval. If the user instead instructs Codex to process one named existing source, Codex notes the omitted recommendation and processes only that source in the same response without another choice question or broader-corpus inspection. Source Processing records which source versions, context, processing type, and scope produced each result.

For a long approved source, Codex reads numbered canonical ranges and incrementally updates one combined `GENERAL_SUMMARY.md`. Searchable chapter/topic headings and canonical line ranges allow focused navigation. All contexts known at initial processing are included together. Before reporting completion, Codex checks full coverage and testimony across ranges; it creates no physical sections or separate document map.

Codex reports completed and failed work through source status, knowledge artifacts and its response. It documents failures, exclusions or postponed sources without relying on a Markdown corpus completion marker.

## Contexts and reprocessing

A user can create a new context for the same source corpus—for example, a different thesis, audience, role, or side of a dispute.

Creating a new context:

- preserves the existing source files, chunks, embeddings, corpus map, and combined summaries when the source versions are unchanged;
- only after initial processing is complete and the user approves a newly introduced context, creates a separate context summary for the selected scope; it does not rebuild or adjust the RAG index;
- preserves previous later-context summaries for comparison and reuse;
- never replaces or deletes previous context artifacts without explicit confirmation.

A source-file change invalidates only the generated information derived from that source. EditorLM marks the affected artifacts as out of date and offers the smallest appropriate Source Processing operation.

## Local project layout

```text
EditorLMProject/
├── sources/                       # Evidence except the four direct reserved subtrees
│   ├── starter/                   # Optional protected starting documents; not evidence
│   ├── excluded/                  # Optional user holding folder; not processed or indexed
│   ├── examples/                  # Optional result examples; not evidence
│   └── templates/                 # Optional user formatting templates; not evidence
├── work/                          # Every editable or generated artifact and format
├── user Skills/                   # User-authored skills; empty on a fresh setup
├── .agents/                       # Hidden native Codex skill discovery metadata
├── .claude/                       # Hidden native Claude Code skill discovery metadata
├── .editorlm/                     # Hidden knowledge, state, skills, templates, and tools
├── AGENTS.md                      # Technical project instructions
├── .gitignore                     # EditorLM local-state exclusion
└── .vscode/                       # Workspace settings
```

`sources/`, `work/` and the empty root-level `user Skills/` directory are created during setup; `sources/excluded/` is optional and created by the user when needed. The `.editorlm`, `.agents`, and `.claude` parents are hidden completely in the normal Explorer view. User skills are not evidence and do not generate misplaced-source warnings. The optional starter, examples and templates folders are created only when needed. All four direct reserved source subtrees are excluded from evidence registration. A same-named folder deeper in an evidence tree is not reserved. This pre-release layout does not migrate former user-skill or excluded directories.

After first setup, Done opens a short, localized Getting Started guide with folder
purposes and the recommended workflow. It is closable and can be reopened through
the panel's Help icon. This is static orientation, not project-stage detection or
workflow control; the assistant still guides the work and obtains required approval.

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
- A user normally defines a Codex-created Project Subject before broad subject-directed Source Processing; a direct request to process one named registered source remains a valid narrow approval without it.
- Initialization records independent conversation and artifact language choices in project `AGENTS.md`, with English as the default for each.
- The EditorLM panel remains limited to initialization, account/file-registration counts, and **Ask the agent how to continue**; Codex guides later work from managed skills and canonical artifacts.
- A user can process the full corpus, a folder, or selected files.
- A user can begin from a preserved starter document and use separate output examples without either role entering Source Processing or semantic retrieval.
- A context introduced after initial processing produces a separate summary only with user approval and without re-embedding unchanged sources.
- A changed source marks only its dependent artifacts out of date.
- The project remains usable without Git; when Git is enabled, EditorLM does not replace the existing Git/VS Code version-control workflow.
