# EditorLM

## Contents

- [Core Concept](#core-concept)
- [Relationship to NotebookLM](#relationship-to-notebooklm)
- [Source Knowledge Base](#source-knowledge-base)
  - [Two summary layers](#two-summary-layers)
- [Codex Agent](#codex-agent)
  - [Embedding and storage boundary](#embedding-and-storage-boundary)
- [Packaging and Branding](#packaging-and-branding)
- [Document Development Workflow](#document-development-workflow)
- [Example](#example)
- [VS Code Interface](#vs-code-interface)
- [Main Principle](#main-principle)

**EditorLM** is a VS Code extension for **AI-assisted, source-grounded document creation**. Its goal is to bring a Codex-style project workflow to complex writing tasks such as legal petitions, case summaries, academic papers, research reports, and other documents built from large collections of source material. The agent host is chosen during setup — Codex, Claude Code (in VS Code), or both; this document says "Codex" for the agent throughout, and everything it says applies equally to Claude Code.

Instead of treating AI writing as a single chat conversation, EditorLM treats a document as a **project that is researched, planned, written, reviewed, and revised over time**. Its value has two connected parts: it prepares the source corpus for reliable work, and it provides **workflow guidance**—curated managed Codex skills and project artifacts that help the user build the right result step by step. Managed skills are discovered through meaningful native envelopes and loaded whole from the authenticated EditorLM service; editable user skills remain local. The user-facing writing path stays short: **Plan, Draft, Review and Verify, Finalize**. Review and source verification are one action, each task-specific skill stays compact, and Codex asks only questions needed for a material decision. The guidance is optional: the user can always use Codex freely.

Its core advantage is **Source Processing: preparing the source corpus for the work that follows**. It is staged rather than one irreversible operation. When a supported file is added or changed, EditorLM automatically performs fast, local **Basic Source Processing**—format/status recording and directly readable text validation where applicable—without invoking AI or a provider. The recommended normal route defines a compact **Project Subject** before AI Source Processing. The user may instead request processing of one named existing source; Codex notes the omitted recommendation and proceeds in the same response because that instruction approves only that file and does not trigger broader corpus inspection. The Project Subject is one prose paragraph of 3–5 sentences and no more than 120 words, limited to the intended output, central question or thesis, perspective or audience, and how sources should support the work.

EditorLM then performs two complementary kinds of Source Processing at the same time: **Global Processing** and **Context Processing**. Global Processing uses Codex's existing document, PDF, presentation, and workspace-tool capabilities to extract source text, then creates a corpus map and general summaries and stores local retrieval data so Codex can navigate a large project without repeatedly reading every document from the beginning. Context Processing creates high-recall summaries in light of the selected Project Subject, preserving potentially useful evidence, qualifications, counterarguments, and source locations for that particular task.

Exceptionally long individual sources use a Codex-led decomposition path. Registry and extracted-text metrics identify likely candidates, but Codex incrementally inspects the document structure and decides the boundaries rather than relying on a smart EditorLM splitter. It creates exact physical section files and a compact document map, summarizes one section at a time, and synthesizes the document-level summaries from those section summaries. The original and complete extracted text remain unchanged, and the sections remain children of one registered source.

This distinction is essential for high-stakes work. A case file summarized for a defendant is not the same as the same file summarized for a plaintiff; the relevant facts, weaknesses, counterarguments, and missing evidence may be different. EditorLM therefore does not treat a context-free summary as sufficient. It keeps the global view for navigation and creates a context-directed view for the work the user actually needs to do, while preserving the original sources for verification.

The user remains in control of this workflow. Project Subject definition is normally conversational, but a proposal, assignment, brief, or other document may itself contain the intended subject. Once enough direction exists, Codex writes the compact draft immediately and asks the user to review the file; there is no separate ask-before-drafting step. Requested changes are applied directly, and only explicit approval activates the subject. When the user explicitly asks Codex to derive or refine the Project Subject from a clearly identified registered document, Codex may perform only the narrow approved local reading or conversion required for that definition; ambiguous scope requires approval, and the limited step does not mark normal Source Processing complete. At any time, users can ask Codex to process new or changed material, reprocess the full corpus, or reprocess selected folders or documents under a different perspective. EditorLM preserves prior context-directed summaries so the user can compare approaches or return to earlier work; it only repeats global processing or embedding when the underlying source material has changed or the user explicitly requests a rebuild.

EditorLM can be distributed first as a VS Code extension, and later as a standalone desktop app built on Code - OSS, with EditorLM branding, icon, theme, bundled extension, and document-focused defaults.

## Core Concept

A user works inside an EditorLM project folder containing source material and working documents:

```text
EditorLM/
├── sources/
│   ├── cases/
│   ├── papers/
│   ├── evidence/
│   ├── notes/
│   ├── excluded/                 # Optional, user-created; not processed or indexed
│   ├── starter/                  # Optional protected starting documents; not evidence
│   ├── examples/                 # Optional result examples; not evidence
│   └── templates/                # Optional user templates; not evidence
├── work/                         # Every editable or generated artifact and format
│   ├── PROJECT_SUBJECT.md
│   ├── PLAN.md
│   └── article.md
├── user Skills/                  # Empty, editable personal skill directory
└── .editorlm/                    # Hidden knowledge, state, templates, and tools
```

VS Code remains the **editor and file-management environment** in the first product stage. EditorLM is the project layer that prepares sources and installs optional workflow guidance as skills and artifact templates. The application UI does not offer workflow shortcuts; Codex reads those project instructions and explains the next step when asked. Codex keeps user-facing replies minimal by default—only the outcome, decision-essential information, and one next action—and expands a point only when the user asks; requested project artifacts retain the detail their purpose requires.

The medical evidence index (`work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`) is a visible user-facing document alongside `work/IMPAIRMENT_SUMMARY.md`; the summary links to its impairment anchors. Approved medical processing updates the index in the same scope. Legacy hidden indexes are preserved and copied to the visible location on resumption with working links repaired.

The project's editable and generated artifacts normally begin as Markdown and all remain under `work/`, including later DOCX, PDF, HTML, or PPTX forms. A protected starter under `sources/starter/` is copied to `work/` before editing; `sources/examples/` and `sources/templates/` provide non-evidence result and formatting guidance. Together with `sources/excluded/`, these are the four direct reserved subtrees under `sources/`; every supported file in any other recursive source folder is evidence. EditorLM processes evidence into local text, source locations, summaries, and retrieval data without changing the originals.

A static, closable Getting Started guide opens after initial setup and through Help (?) at the bottom of the panel. It briefly explains folders and the recommended workflow, without inspecting artifacts or deciding the project's current stage. The agent remains responsible for ongoing guidance.

Git can be offered as an optional local version-history layer. A user may initialize a Git repository for an EditorLM project or use an existing one to keep snapshots, inspect changes, and revert files safely. EditorLM does not build a separate version database. Codex's existing proposed-edit review provides the temporary before-write comparison; persistent history and safe reverts are provided by Git when the user enables it. Without Git, EditorLM still works normally and the user has VS Code's ordinary undo, but no EditorLM-managed version history.

## Relationship to NotebookLM

Google NotebookLM is useful for exploring, summarizing, and asking questions about a collection of sources. The limitation for serious writing work is that the result often becomes one large text artifact that is difficult to edit, restructure, and continue developing in a controlled way. If the user wants to change only one part of the argument, plan, or draft, the surrounding text and source-grounded reasoning can be hard to manage.

EditorLM is designed around that problem. It keeps the work in normal project files, separates planning from drafting, and lets the user revise any intermediate artifact before the agent continues. This follows the same logic as good software engineering: the agent should not immediately create the final product. It should first understand the assignment, inspect the available material, make a plan, expose that plan for review, and only then implement it. The same approach applies to high-quality legal, academic, and professional writing.

## Source Knowledge Base

EditorLM indexes the project's source folders before or during writing.

For large corpora, the user and Codex first agree the compact Project Subject, then Codex assesses a source-processing scope and waits for the user's approval before reading or creating knowledge artifacts. This source-processing capability—not generic chat—is the main advantage of EditorLM. It turns a source library into a durable, navigable project knowledge base that Codex can use efficiently across many threads and tasks.

The baseline pipeline is:

```text
User-and-Codex work-context artifact
    ↓
Source files
    ↓
Text extraction
    ↓
Codex general summaries and context-directed summaries
    ↓
Semantic chunking
    ↓
Embeddings from a dedicated embedding provider
    ↓
Vector database
```

The original sources remain available alongside the summaries and embeddings.

### Two summary layers

**Approved summary-waiver policy (2026-09-09; implementation pending).** Summaries remain required by default. EditorLM automatically waives the verified managed impairment schedule using trusted source version and digest; the agent defaults to a waiver only for the text of laws and regulations identified from content during authorized source preparation. Appendices and schedules within those sources follow the source; they are not separate eligibility categories. The policy does not extend to other legal documents, including judgments, opinions, contracts, pleadings or commentary. User decisions override both defaults and survive re-registration. Record status, decision origin and reason separately from summary completion; retain text/version/location validation and the existing search and embedding tools. A navigation notice is not a content summary and must never be registered as `navigation.generalSummaryPath` for a waived source. Preserve existing summaries and vectors. See [Summary Waiver Policy](../Document_plan/implementation/10_Summary_Waiver_Policy.md) for the planned skill and code changes; they are not yet implemented.

EditorLM keeps two complementary summaries for each document:

```text
knowledge/documents/<document_id>/
├── GENERAL_SUMMARY.md
└── task_summaries/
    └── <task_slug>.md
```

- **General summary** — produced during Global Processing. It describes the document's subject, structure, main claims, evidence, important terms, and likely uses. It helps Codex navigate the repository later.
- **Context-directed summary** — produced during initial Context Processing from each document together with the selected Project Subject. It is deliberately high-recall: it captures potentially relevant material, qualifications, counterarguments, and source locations rather than merely a short overview. More context-directed summaries can be created later when the user begins a materially different task.

The context-directed summary is not a replacement for the original source. It is a reusable research artifact that helps Codex decide which original passages to read next. It must be tied to both the work context and the version of the source document that produced it.

Changing the work context does not require any RAG processing for unchanged source text. The normalized text, global summaries, chunks, semantic vectors, and semantic index remain reusable for the same source version; Codex creates only new context-directed summaries. Codex uses the active context and question when it queries the unchanged RAG data. The user can apply a new context to the full corpus, selected folders, or individual documents, while retaining the earlier context summaries for comparison.

This gives Codex three levels of knowledge:

- **Corpus-level understanding** — the corpus map and general summaries help determine which documents are relevant.
- **Context-level understanding** — context-directed summaries focus the user's actual work without losing relevant detail.
- **Precise evidence retrieval** — original text can be retrieved when the agent needs to support a particular statement, quotation, citation, or argument.

The agent therefore does not need to load every source into its context window.

After Source Processing, the user can work with Codex through ordinary prompts. The prompts can be open-ended, because Codex already has access to the summarized and embedded project knowledge base. The user can direct Codex to a particular source or folder by its workspace-relative path; VS Code Explorer already offers **Copy Relative Path** in its context menu. Codex can also use the corpus map and retrieval system to find relevant material itself. EditorLM can propose reusable writing skills and prompt patterns, such as making a plan that contains the document outline, listing issues, comparing sources, drafting a section, reviewing a section, or translating between languages. A user could write instructions in one language and ask for the resulting document, plan, or presentation in another.

## Codex Agent

EditorLM uses the Codex agent as its reasoning and execution engine. Codex performs the AI work: understanding the assignment, deciding what to research, reading sources, producing general and context-directed summaries, planning, drafting, reviewing, and revising.

EditorLM is therefore not intended to build a second generic writing agent beside Codex. Its job is to prepare and maintain the project knowledge that lets Codex work well with a large source corpus, and to curate the optional skills and artifact-based workflow that helps the user develop a document deliberately.

EditorLM follows a reuse-first rule: it uses Codex for agent chat, threads, native skill discovery and execution, edit proposals, approvals, and file writing; VS Code for Markdown editing and file management; and Git, when enabled, for persistent version history. EditorLM builds the differentiated Source Processing, retrieval, source-grounding, and managed-skill layer that those tools do not provide. Managed workflow bodies are standalone server-side Markdown loaded whole through one generic authenticated MCP call after native envelope activation; this preserves Codex's skill mechanism rather than creating a second runtime. User skills remain editable and local. A `sources/excluded/` folder keeps documents intentionally outside the active corpus; its contents are not processed or indexed. Move a document to an ordinary source folder before including it as evidence.

```text
                  EditorLM
                     │
                     ↓
               Codex Agent
                     │
          ┌──────────┼──────────┐
          ↓          ↓          ↓
        Files      Tools       RAG
                               │
                         Vector Database
                               │
                         Source Library
```

EditorLM does not duplicate Codex's normal file-reading or search abilities with document-specific tools. It keeps corpus maps and summaries in predictable local Markdown files, and its semantic retrieval results point to the relevant source file and location. Codex then decides which summary, normalized text, or original passage to open with its existing file reading, Python, workspace-search, and shell capabilities.

The one additional capability EditorLM exposes is local semantic retrieval: it returns compact normalized excerpts with precise source pointers when a meaning-based search is useful. These excerpts are navigation evidence rather than verified claims; Codex opens and checks the indicated local source before relying on it.

### Embedding and storage boundary

Embeddings are the exception to the "Codex does the AI work" rule. EditorLM needs a dedicated embedding capability to make the corpus searchable by meaning. The MVP uses OpenAI `text-embedding-3-large` through the EditorLM embedding gateway, selected for high-quality English and non-English semantic retrieval. The provider boundary remains replaceable, and local models remain a later option rather than requiring users to download or run a large model in the first version.

Embedding is incremental per source. Once a source's required knowledge artifacts and per-source completion record exist, Codex embeds it automatically with an internal exact-source quote, even if other registered sources remain unprocessed. Retrieval is described as partial until the remaining useful sources are processed and indexed.

When embeddings are produced in the cloud, only the text chunks needed for embedding are sent to that provider. The resulting numeric vectors, source metadata, summaries, and retrieval index are stored locally in the project. This preserves a local project knowledge base even if embedding computation happens remotely.

Codex's ChatGPT sign-in covers the agent-work path; it does not pay for hosted embedding calls. Installation has one consent gate with two acknowledgements: Codex uses the user's ChatGPT account under its plan and limits, and embedding/search consume EditorLM tokens under the user's EditorLM plan. The same gate discloses and approves registration of EditorLM's local MCP tools with the selected agent host, preventing later per-tool permission prompts. A VSIX-only installation uses the same gate. The acknowledgement does not authorize a future token purchase, which requires separate transaction confirmation.

The commercial model is that the user signs in to Codex or Claude with their own eligible account and uses the agent directly for agent work, and also creates a free EditorLM account for EditorLM-provided services. The free beta grants each verified account 2,000,000 embedding tokens with manual replenishment; later EditorLM plans will charge for Source Processing and application value. EditorLM opens Codex's existing VS Code panel, while Codex owns its own sign-in experience and stores and refreshes the user's authentication. EditorLM must never ask for the user's ChatGPT password or handle ChatGPT tokens.

EditorLM can also use capabilities that Codex already has, including converting project files between formats. For example, the agent can help turn Markdown drafts into Word documents, PowerPoint presentations, PDFs, or other deliverable formats, while keeping the source project files available for continued editing.

Because Codex supports plugins, EditorLM can grow through plugin-based workflows. Plugins can provide additional document tools, import/export formats, Source Processing steps, source connectors, citation tools, or domain-specific writing workflows without changing the core idea of the project.

## Packaging and Branding

EditorLM should begin as a normal VS Code extension. This is the fastest and simplest first stage: users who already have VS Code can install EditorLM, test the workflow, and give feedback while the core source-management, planning, drafting, and verification features mature.

After the extension proves the product, EditorLM can become a standalone desktop app. The standalone version would be based on Code - OSS, with the EditorLM extension bundled inside, so users can download one application and start working without manually installing VS Code and then installing the extension.

The staged roadmap is:

- **Stage 1: VS Code extension** — build and validate the core product inside existing VS Code.
- **Stage 2: guided installer or extension pack** — reduce setup friction by installing recommended settings, dependencies, and EditorLM project defaults.
- **Stage 3: standalone desktop app** — distribute a branded Code - OSS based application with EditorLM built in.

EditorLM can also have its own visual identity. In the current extension, that identity is limited to a compact initialization/status panel and minimal setup welcome surface; workflow-specific UI is deliberately excluded. A custom VS Code-based app can go further with the app name, icon, default theme, bundled extensions, and product-specific settings without moving agent guidance out of Codex.

The practical tradeoff is that a normal extension is much easier to build, update, and distribute, while a full custom app gives a stronger product experience but requires maintaining a VS Code/Code - OSS distribution. If EditorLM becomes a standalone app, it should avoid using Microsoft's VS Code name and branding unless the distribution rules explicitly allow it.

## Document Development Workflow

EditorLM follows a staged workflow rather than immediately generating a finished document.

```text
Initialize the project
          ↓
Add and automatically register sources
          ↓
Agree Project Subject with the registered corpus in view
          ↓
Process relevant sources
          ↓
Research relevant sources when needed
          ↓
Create document plan and outline
          ↓
Human review
          ↓
Draft section
          ↓
Review content and verify claims/citations
          ↓
Revise if needed
          ↓
Finalize and visually check DOCX or PPTX
```

Each stage produces persistent, editable files, for example:

```text
PROJECT_SUBJECT.md
PLAN.md
article.md
review.md
```

The human can edit these files directly before asking the agent to continue.

## Example

A lawyer could place 80 judgments, pleadings, exhibits, and research papers in the `sources` folder and tell Codex:

> Prepare a plan for a response to the motion, including the document outline and the evidence each section needs. Do not draft the response yet.

EditorLM first analyzes and searches the source collection and creates:

```text
plan.md
```

The lawyer reviews and modifies the plan.

The next instruction could be:

> Plan section 4 paragraph by paragraph and identify the sources that should support each paragraph.

EditorLM might produce:

```text
4. Legal Argument

¶21 — Explain the applicable legal test
       Sources: Case A, Case B

¶22 — Apply requirement 1 to the facts
       Sources: Exhibit 3, Case A

¶23 — Address respondent's argument
       Sources: Response.pdf

¶24 — Rebut the argument
       Sources: Case C, Case D
```

Only after approval does the user ask EditorLM to draft the section.

The Codex agent then retrieves the relevant original passages, writes the section into the actual document, and can subsequently review its claims against the sources.

## VS Code Interface

EditorLM keeps the target design to three columns. The left sidebar keeps VS Code's native Explorer file tree visible and shows the separate EditorLM initialization/status section below it; Codex remains the normal right-side chat:

```text
┌────────────────┬───────────────────────────┬─────────────────┐
│ EXPLORER       │ DOCUMENT                  │ CODEX CHAT      │
│                │                           │                 │
│ sources/       │ article.md                │                 │
│  cases/        │                           │                 │
│  papers/       │ # 4. Fair Use             │ Current task    │
│                │                           │                 │
│ work/      │ The court held that...    │                 │
│  plan.md       │                           │                 │
│  section4.md   │                           │                 │
│                │                           │                 │
│ work/         │                           │                 │
│  article.md    │                           │                 │
│                │                           │ Ask Codex...    │
└────────────────┴───────────────────────────┴─────────────────┘
```

In the illustration, EditorLM uses its own section below the Explorer tree—not Codex chat and not a duplicate file tree. Before initialization it handles the two usage acknowledgements, EditorLM account, and local project setup. After initialization it shows concise account/file-registration counts and a large **Ask the agent how to continue** line. It does not inspect project milestones, explain the workflow, or provide stage-specific prompts or controls. Research, planning, drafting, review, verification, AI Source Processing, and automatic embedding use Codex skills and local tools. Codex ends every response with one clear next action for the user.

## Main Principle

EditorLM is **not another RAG chatbot**.

It combines:

- **VS Code** — editor and project/file environment
- **Codex** — autonomous agent and reasoning
- **RAG** — persistent knowledge of the complete source collection
- **EditorLM** — Source Processing, source management, and optional workflow guidance through curated skills and project artifacts

The result is essentially:

> **An IDE for documents — bringing the project-based, agentic workflow of AI coding tools to research-intensive writing.**

The key differentiator is that the AI does not merely answer questions about sources or generate a document in one step. It helps the user **develop the document as a structured project**, while the user remains able to inspect, edit, approve, reject, and revise every intermediate and final artifact.
