# EditorLM Project Guide

## Project purpose

EditorLM is an AI-assisted, source-grounded document-development project environment. It brings a project-based agent workflow to research-intensive writing, including legal, academic, and professional documents.

The product begins as a VS Code extension and may later become a standalone Code - OSS-based desktop app with EditorLM branding and document-focused defaults.

## Current stage

This repository is currently in product-definition and planning mode. Preserve the core vision in `Docs/EditorLM_Project_Summary.md`; do not begin implementation, select a final technology stack, or add speculative dependencies unless the user explicitly asks.

Treat requests to review, discuss, critique, or assess a plan as read-only. Do not edit files or begin implementation unless the user explicitly asks for the requested change.

## Big-picture workflow

EditorLM is not a second chat, editor, planner, or file explorer. VS Code is the workspace, Codex is the agent and writing partner, and EditorLM supplies the structured project shell plus source-grounded knowledge artifacts that help Codex navigate a large corpus efficiently.

1. **Create or sign in to an EditorLM account.** Before project setup, the user signs in with passwordless email. During the invite-only beta, an active invitation grants a free server-side allowance; later, this same step may offer payment. This account is distinct from ChatGPT/Codex and never contains project files.
2. **Set up the project.** Only an active EditorLM account may select **Set Up EditorLM Project** in the EditorLM panel and choose English or Hebrew separately for conversation and artifacts. EditorLM keeps `sources/` and user-facing Markdown documents visible at the project root. It hides its managed default skills, user skills, tools, source knowledge, processed text, state, and excluded material under `.editorlm/`, and hides `.editorlm/` and `AGENTS.md` in VS Code Explorer. Root `AGENTS.md` directs Codex to `.editorlm/PROJECT_MAP.md`.
3. **Define the Project Subject.** The panel tells the user to type `Start Project Definition` in Codex. Codex asks first: “What are you writing, and what will be your sources?” It asks only focused follow-ups, then helps create `PROJECT_SUBJECT.md`. The subject becomes active only after explicit user approval.
4. **Add sources.** The user puts evidence in `sources/`, including subfolders. EditorLM automatically performs only Basic Source Processing: local format/readiness records and directly readable-text validation. It makes no AI or provider request. `.editorlm/excluded/` is deliberately outside the corpus.
5. **Let Codex assess AI Source Processing.** When useful, the user asks `Assess Source Processing` or asks naturally about the sources. Codex reads the project state, decides whether summaries would help, recommends the smallest useful scope, explains why, and waits for the user’s approval. Only then may it run the documented local processing tool to create corpus navigation and summary artifacts. The user may edit the skill to waive future approval.
6. **Let Codex assess embedding separately.** After summaries exist, Codex decides whether semantic retrieval would materially help. It proposes only the useful already-processed sources and waits for separate approval before it runs an embedding tool. Embedding is never automatic and a new Project Subject never rebuilds unchanged vectors.
7. **Check the evidence, then work.** Before proposing a plan, Codex identifies likely missing material and asks whether the user wants to add it, explicitly authorize a web search, or proceed without it. It repeats that permission rule during research, planning, drafting, review, and verification. Codex then helps create `PLAN.md`, drafts, and reviews using the normal file-edit approval flow.
8. **Keep the project alive.** New or changed sources receive only automatic Basic Source Processing. Codex may later recommend AI processing or embedding again if it is now materially useful. It never silently processes sources, uses the web, sends a provider request, or replaces user work.

### Operating rule for every Codex response

End every response with one clear, short next action for the user: a focused question, an approval request, a phrase to type, or a file to review. Do not end with an answer that leaves the user unsure how to proceed.

## Product principles

- Apply a reuse-first rule: use existing Codex, VS Code, or Git capabilities before building an EditorLM equivalent. EditorLM's differentiated layer has two parts: Source Processing and source-grounded knowledge; and workflow guidance through curated, editable Codex skill artifacts that help the user create and review the right project artifacts. Do not build a duplicate skill runtime.
- Treat the Project Subject as editable Markdown created by the user and Codex through their normal chat, skill, and file-writing workflow. EditorLM may select and read it before Source Processing, but must not add its own context questionnaire, planning chat, or artifact editor.
- In an initialized EditorLM project, use `.editorlm/PROJECT_MAP.md` as Codex's source-grounded navigation entry point. It links the active Project Subject, corpus map, generated source knowledge, user-facing artifacts, and available skills. Keep it current when EditorLM initializes the project or Source Processing changes those generated artifacts.
- Initialization creates a project `AGENTS.md` language policy with independent conversation-language and artifact-language choices; English is the default for both. The workflow must be proactive in suggesting and initiating the next guided step. EditorLM automatically performs only fast, local Basic Source Processing after supported source files are added or changed. Codex—not a panel button—assesses whether AI Source Processing or embedding would help, proposes the smallest useful scope, and waits for the user's explicit approval unless the editable project skill waives it. Codex must end every response with one clear, relevant next action for the user; it must never leave the user without direction.
- Default workflow files, default skills, and local tools are EditorLM-managed under `.editorlm/`. The user keeps custom skills under `.editorlm/skills/user/`. The EditorLM Settings action **Restore EditorLM Workflow Defaults** may reset only managed workflow logic; it must preserve sources and user-facing project documents.
- Do not wrap normal Codex abilities in EditorLM methods. Codex reads files, summaries, and original sources with its existing file, workspace-search, Python, and shell capabilities. EditorLM supplies predictable local artifacts, source pointers, and only the persistent semantic retrieval capability that Codex does not already provide. Codex controls when to call it, its query, scope, requested result count, and any follow-up searches.
- EditorLM owns non-Codex provider credentials. Keep those keys server-side behind the narrow EditorLM embedding gateway; users use an EditorLM account and never manage separate provider accounts or keys. Keep source files, knowledge artifacts, and vectors local.
- The approved MVP embedding model is OpenAI `text-embedding-3-large`, behind a replaceable EditorLM gateway boundary. Change it only after evaluating the retrieval corpus, cost, and privacy requirements.
- The approved MVP service access model is an invite-only EditorLM beta with server-configured allowances and rate limits, using passwordless email sign-in. Payment collection and a usage dashboard are later work.
- The approved MVP local index is `.editorlm/index.sqlite`, with vector BLOBs and exact local dot-product ranking. Do not add a native SQLite vector-search extension unless evaluation shows it is needed at larger scale.
- Treat RAG as source-version data, not context data. For an unchanged source corpus, a new work context triggers only Codex's context-directed summarization; it never rebuilds, adjusts, or duplicates normalized text, chunks, vectors, or the semantic index.
- Treat `.editorlm/excluded/` as a user-managed holding folder for documents deliberately outside the active corpus. EditorLM must not process, index, summarize, or raise placement alerts for its contents, and Codex must not use them as project evidence unless the user explicitly asks. This is not a persistent EditorLM processing state: moving a file into `sources/` makes it eligible for normal discovery and processing.
- Treat documents as persistent projects, not one-shot chat outputs.
- Keep source material, Project Subjects, plans, drafts, reviews, and revisions inspectable and editable.
- Support staged work: understand, research, plan, approve, draft, verify, review, and revise. The plan contains the document outline and section structure; do not require a separate outline artifact or outline skill.
- Keep original sources available and ground substantive claims in retrievable evidence.
- Design for human control and explicit review, especially for legal or other high-stakes writing.
- Prefer a small, testable MVP over broad platform ambitions.

## Planning guidance

- Do not change an approved product plan, layout, workflow, or scope merely to work around an implementation difficulty. Report the limitation and ask the user for an explicit design decision; change the plan only after that approval.
- When starting a genuinely new plan, use the `grill-me` skill to clarify the important decisions before producing the plan. This does not apply when correcting, adjusting, or continuing an already agreed plan.
- Separate product vision, MVP scope, architecture, roadmap, and implementation tasks into distinct documents.
- State assumptions, open questions, non-goals, and decision criteria plainly.
- Prioritize source provenance, citation/claim verification, privacy, and reliable ingestion early in planning.
- Do not present model output as verified legal, academic, or factual advice without an evidence-review workflow.

## File conventions

- Keep product documentation in `Docs/` using Markdown.
- Use `Docs/Repository_Context.md` as the repository documentation index. Update it in the same change whenever a Markdown document is added, deleted, renamed, or materially repurposed.
- Use clear, durable filenames such as `MVP_Scope.md`, `Architecture.md`, `Roadmap.md`, and `Open_Questions.md` when those artifacts are requested.
- Preserve user-authored text and make focused edits; do not rewrite whole documents unless asked.

## Relevant skills

Use the available skills when their task matches:

- `grill-me` for clarifying a new product or feature idea before planning or implementation.
- `ubiquitous-language` for establishing and maintaining a shared glossary of product and domain terms.
- `plan-review` for a read-only review of a product, feature, or implementation plan before approval.
- `stage-review` for a read-only review of an implemented, approved stage before human sign-off.
- `tdd-stage` for an approved behavior-changing implementation stage that can be covered by automated tests.
- `documents:documents` for creating, editing, rendering, or visually verifying Word documents.
- `pdf:pdf` for reading, creating, inspecting, rendering, or verifying PDFs.
- `presentations:Presentations` for slide decks.
- `spreadsheets:Spreadsheets` for standalone spreadsheet artifacts.
- `imagegen` for new raster visual assets, such as product imagery or mockups.
- `openai-docs` for current, authoritative information about Codex, OpenAI products, APIs, pricing, or capabilities.
- `sites:sites-building` and `sites:sites-hosting` only if the project becomes a hosted website or contains `.openai/hosting.json`.

Do not use browser automation, external connectors, or plugin-management workflows unless the requested work requires them.

## Verification

- For planning and documentation changes, check factual consistency with the project summary and ensure Markdown renders cleanly.
- For future implementation work, run the relevant formatter, tests, and build checks before reporting completion.
- For source-grounded capabilities, maintain evaluation cases that cover expected retrieval, exact source locations/citations, and deliberately unsupported claims.
- Never claim a citation, source link, or generated deliverable has been verified unless it has actually been checked.

## Local release versioning

- The first package version is `0.0.1`. Before each subsequent local VSIX update, increment the patch version in `package.json` by one: `0.0.2`, `0.0.3`, and so on.
- When Stage 10 is completed and approved, set the package version to `0.1.0` for that release.
