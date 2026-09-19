> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# EditorLM MVP Scope

## Contents

- [Purpose](#purpose)
- [Target user and outcome](#target-user-and-outcome)
- [MVP workflow](#mvp-workflow)
- [In scope](#in-scope)
- [Acceptance criteria](#acceptance-criteria)
- [Out of scope](#out-of-scope)
- [Dependencies and open decisions](#dependencies-and-open-decisions)

## Purpose

The MVP validates EditorLM's two-part differentiated value: **Source Processing** makes a local source corpus useful to Codex for a specific writing objective, and **workflow guidance** helps the user create the needed project artifacts through curated, editable Codex skills. It does not attempt to replace Codex, VS Code, or Git.

## Target user and outcome

The first target user is a student, academic, researcher, or industry professional preparing a source-based paper or report.

The user should be able to turn a folder of mixed research material into a source-grounded Markdown plan for a defined question or thesis, inspect the evidence behind it, and continue working with Codex in the normal editor workflow.

## MVP workflow

1. The user creates or signs in to an active EditorLM account, then opens a folder in VS Code and initializes it as an EditorLM project, choosing conversation and artifact languages (English is the default for both).
2. EditorLM creates missing project folders and default Codex skills, writes the language policy into project `AGENTS.md`, and safely previews any proposed organization of existing files.
3. EditorLM registers supported files already under `sources/` and continues updating the registry as files are added, changed, moved, or deleted. Its initialized panel shows only account/file counts and **Ask the agent how to continue**.
4. When the user asks how to continue, Codex reads the managed skills and canonical project artifacts, explains the current position, and guides the user. The user and Codex create a compact **Project Subject** when appropriate: one paragraph of 3–5 sentences, maximum 120 words, containing only the intended output, central question or thesis, relevant perspective or audience, and the role of the sources.
5. Codex assesses the smallest useful AI Source Processing scope and requests the required approval; the application does not explain or initiate that workflow.
6. EditorLM performs the approved Source Processing scope, creates one combined `GENERAL_SUMMARY.md` per source when required, and stores the resulting knowledge artifacts and retrieval index locally.
7. When processing and automatic embedding complete, Codex checks current source status and guides the user through evidence review and planning when appropriate.
8. Codex uses EditorLM's retrieval tools, source links, combined summaries and any separately approved later-context summaries to identify supporting original passages.
9. Codex creates or edits the Markdown file through its native proposal and approval flow; the user reviews the result in VS Code.
10. The user can approve an additional summary for a context introduced after initial processing without re-embedding unchanged sources.

## In scope

- A TypeScript/Node.js VS Code extension that installs and verifies the selected agent host — Codex, Claude Code, or both — through signed capability packages, without a custom agent protocol integration.
- An EditorLM account and narrow embedding gateway. The extension sends authenticated normalized chunk batches; the gateway uses EditorLM-owned provider credentials and returns vectors. It does not store the corpus or vectors.
- Two required installation or first-run acknowledgements cover agent-account usage and EditorLM token costs. Free e-mail self-signup then grants each verified account a server-configured 2,000,000-token allowance with a per-account rate limit; the balance is visible in the panel and on the account page, and warnings appear at 75% and exhaustion.
- OpenAI `text-embedding-3-large` for MVP embeddings, behind the replaceable EditorLM gateway boundary.
- A normal local project folder with visible `sources/` and `work/`, plus hidden `.editorlm/` knowledge and state. Optional `sources/starter/`, `sources/examples/`, and `sources/templates/` are reserved non-evidence subtrees.
- One local `.editorlm/index.sqlite` database for source records, chunks, locations, processing data, and vector BLOBs. The MVP performs exact local dot-product ranking and does not require a SQLite vector-search extension.
- Optional Git initialization only; version history, commits, and reverts remain Git/VS Code features.
- Source input: selectable-text PDF, DOCX, PPTX, RTF, Excel (`.xlsx`, `.xls`), CSV, Markdown, plain text, common source-code and text-configuration formats, and images.
- Codex-assisted extraction of supported text and source locations where the format allows it. EditorLM uses Codex's existing document, PDF, presentation, and workspace-tool capabilities rather than building a separate extraction engine; it preserves the resulting normalized text and location metadata locally.
- Model vision for diagrams, charts, layouts, visual slide content, and short visible labels; output is labeled as AI-derived. Stage 10 supplies local OCR and agent review for scanned pages and supported text-heavy images.
- Per-source processing: current canonical text and locations, a corpus description, one combined `GENERAL_SUMMARY.md` containing all initially known contexts when required by policy, chunks and embeddings.
- Optional later-context summaries stored under `contexts/<context-id>.md`, created only for a context introduced after initial processing and with user approval.
- Incremental reading of long approved sources in canonical ranges while updating the same combined summary, with continuous coverage checks and no persistent section files, section summaries, separate document map or smart splitting algorithm.
- Local semantic retrieval index with exact source links where available. Normalized extracted text is available to Codex for its existing Python and workspace keyword-search tools; EditorLM does not build a duplicate keyword index.
- The sole additional Codex-facing retrieval capability is semantic search, which returns source pointers. Codex itself opens summaries, normalized text, and original sources using its existing capabilities; EditorLM does not add wrappers for those ordinary operations.
- Normal workspace-relative paths in Codex prompts for source files, folders, and project Markdown artifacts; users can obtain them with VS Code Explorer's existing **Copy Relative Path** command.
- Optional workflow guidance through default Codex skill folders supplied in each project: `project-subject`, `source-processing`, plan, draft, review, and finalize. The `review` skill also handles verification requests. Codex selects the matching skill from the user's natural request and canonical project state; the application does not provide skill shortcuts or a workflow stage detector. Users can create or edit skills with Codex and reuse them by copying the complete folder to another project's `user Skills/` directory. EditorLM does not create a separate skills runtime or skills database.
- Codex-managed ChatGPT authentication, threads, model/effort controls, proposed edits, and approvals.
- Users may ask Codex to convert Markdown working documents into DOCX, PDF, PPTX, or other deliverables using Codex's existing capabilities. EditorLM does not build a separate export engine or export UI.
- Concise account and local file-registration counts in the panel. Processing decisions, per-file remediation, token usage explanations, and later workflow guidance remain agent-led for now.
- Independent conversation-language and artifact-language choices, recorded in project `AGENTS.md`; English is the default for both. Default project skills are translated into the selected conversation language when it is not English.

## Acceptance criteria

The MVP is ready for a user test when all of the following work in one local project:

- A user can operate Codex freely: ask ordinary questions, create or edit Markdown documents, and use Codex's normal skills and file-edit workflow without being forced through an EditorLM workflow.
- A user can choose an optional workflow skill and receive a useful next artifact or review step, such as a Project Subject, research notes, a plan, a draft section, or a verification checklist.
- An active EditorLM account can initialize an empty folder or an existing research folder without moving files until the user approves each proposed move.
- A user can create a compact Project Subject with Codex before the first normal Source Processing run, including by asking Codex to distill it from a clearly identified registered document through a narrow local-reading path. Its prose body remains one paragraph of 3–5 sentences and no more than 120 words.
- For a long approved source, Codex reads bounded canonical ranges, incrementally updates the same combined summary, preserves cross-range evidence, records resumable progress, and verifies continuous full-source coverage without creating section artifacts.
- After initialization, the application displays **Ask the agent how to continue** while Codex derives and explains the next useful step from the managed skills and canonical project artifacts.
- A user can choose separate conversation and artifact languages and see the resulting policy in project `AGENTS.md`.
- A user who selects a non-English conversation language receives all default project skills in that language.
- A user can process at least one source in each supported text format and see its combined summary and any separately approved later-context summary.
- A user can receive a labeled model-vision result for non-text images and reviewed local OCR text for supported scans on Windows.
- A user can ask a source-grounded question and follow its source links back to the relevant original file and location where available.
- A user can ask the review skill to verify sources and receive a clear result for each checked reference: correct source/location and supported claim, incorrect or incomplete reference, uncertain support, or unsupported claim.
- A user can use `@` to constrain a Codex request to a file, folder, plan, or draft.
- A user can ask Codex to create or revise `work/PLAN.md` using the processed corpus, then review the change through Codex's normal approval flow.
- A user can approve a later-context summary for the same unchanged source without re-embedding the corpus.
- A user can inspect processing failures and retry only the affected source files.

## Out of scope

- A custom agent, custom chat engine, parallel session history, custom Markdown diff system, custom model/account controls, or wrappers for Codex's normal file-reading/search operations.
- Persistent version history outside Git.
- Representative OCR approval; native macOS OCR packaging and validation are deferred to [Stage 23](../Implementation/23_macOS_Feature_Parity.md).
- Formal citation formatting or reference-manager integrations.
- A custom EditorLM export engine, conversion workflow, or export UI.
- Payment collection, a hosted analytics dashboard, or a hosted corpus/vector database. The EditorLM account, embedding gateway and account website are in scope solely to provide EditorLM-paid embeddings securely and to show the user's own balance and usage.
- A standalone Code - OSS distribution.
- Legal-specific workflows, legal databases, web connectors, and third-party source connectors.
- Local embedding models.

## Dependencies and open decisions

The first test release targets Windows x64 (macOS is deferred to Stage 23); the account/gateway authentication, rate-limit, usage-record and deletion design is settled in the [Accounts, Signup and Billing Policy](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md). The remaining open decisions are listed in [Open Technical Decisions](../Future_Plans/Open_Technical_Decisions.md).
