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

**EditorLM** is a VS Code extension for **AI-assisted, source-grounded document creation**. Its goal is to bring a Codex-style project workflow to complex writing tasks such as legal petitions, case summaries, academic papers, research reports, and other documents built from large collections of source material.

Instead of treating AI writing as a single chat conversation, EditorLM treats a document as a **project that is researched, planned, written, reviewed, and revised over time**. Its value has two connected parts: it prepares the source corpus for reliable work, and it provides **workflow guidance**—curated, editable Codex skills and project artifacts that help the user build the right result step by step. The user can begin by developing the main question or idea with Codex, create and refine an outline together, then write the document in deliberate stages rather than generating one large final draft at once. Typical skills guide research, planning, outlining, drafting, reviewing, and verification; Codex asks clarifying questions, proposes the next useful step, and keeps the user involved in the decisions throughout. The guidance is optional: the user can always use Codex freely.

Its core advantage is **Source Processing: preparing the source corpus for the work that follows**. It is staged rather than one irreversible operation. When a supported file is added or changed, EditorLM automatically performs fast, local **Basic Source Processing**—format/status recording and directly readable text validation where applicable—without invoking AI or a provider. Before the user starts **AI Source Processing**, the user and Codex create and refine an editable **Project Subject** in their normal workflow. It records the theme, what they are trying to produce, the central question or thesis, role or perspective, audience, constraints, and important issues. EditorLM reads the selected Project Subject to direct the AI work from the beginning; it does not build a separate questionnaire or planning chat.

EditorLM then performs two complementary kinds of Source Processing at the same time: **Global Processing** and **Context Processing**. Global Processing uses Codex's existing document, PDF, presentation, and workspace-tool capabilities to extract source text, then creates a corpus map and general summaries and stores local retrieval data so Codex can navigate a large project without repeatedly reading every document from the beginning. Context Processing creates high-recall summaries in light of the selected Project Subject, preserving potentially useful evidence, qualifications, counterarguments, and source locations for that particular task.

This distinction is essential for high-stakes work. A case file summarized for a defendant is not the same as the same file summarized for a plaintiff; the relevant facts, weaknesses, counterarguments, and missing evidence may be different. EditorLM therefore does not treat a context-free summary as sufficient. It keeps the global view for navigation and creates a context-directed view for the work the user actually needs to do, while preserving the original sources for verification.

The user remains in control of this workflow. At any time, they can ask EditorLM to process new or changed material, reprocess the full corpus, or reprocess selected folders or documents under a different perspective. EditorLM preserves prior context-directed summaries so the user can compare approaches or return to earlier work; it only repeats global processing or embedding when the underlying source material has changed or the user explicitly requests a rebuild.

EditorLM can be distributed first as a VS Code extension, and later as a standalone desktop app built on Code - OSS, with EditorLM branding, icon, theme, bundled extension, and document-focused defaults.

## Core Concept

A user works inside an EditorLM project folder containing source material and working documents:

```text
EditorLM/
├── sources/
│   ├── cases/
│   ├── papers/
│   ├── evidence/
│   └── notes/
│
├── excluded/                     # Documents intentionally outside the active corpus
│
├── knowledge/
│   ├── corpus/
│   │   └── CORPUS_MAP.md
│   └── documents/
│       └── smith_knowledge/
│           ├── GENERAL_SUMMARY.md
│           └── task_summaries/
│               └── fair_use_analysis.md
│
├── planning/
│   ├── project_subject.md
│   └── plan.md
│
└── draft/
    └── article.md
```

VS Code remains the **editor and file-management environment** in the first product stage. EditorLM is the project layer that prepares sources and offers optional workflow guidance—skills, artifact templates, and next-step shortcuts—for research, planning, drafting, review, and verification.

The project's editable working artifacts are Markdown files. The user and Codex plan, draft, review, and revise the `.md` files directly; DOCX, PDF, PPTX, and other formats are export deliverables rather than working files. Users can ask Codex to create those deliverables with its existing capabilities, while EditorLM does not build a separate export engine. Source files are different: they may be PDF, DOCX, PPTX, RTF, Excel, CSV, Markdown, plain text, or images. EditorLM processes those sources into text, source locations, summaries, and retrieval data without treating them as the documents the agent edits. In the MVP, images and scanned pages use model vision for description or visible-text transcription; dedicated OCR for long text-heavy images and scanned documents is a later capability.

Git can be offered as an optional local version-history layer. A user may initialize a Git repository for an EditorLM project or use an existing one to keep snapshots, inspect changes, and revert files safely. EditorLM does not build a separate version database. Codex's existing proposed-edit review provides the temporary before-write comparison; persistent history and safe reverts are provided by Git when the user enables it. Without Git, EditorLM still works normally and the user has VS Code's ordinary undo, but no EditorLM-managed version history.

## Relationship to NotebookLM

Google NotebookLM is useful for exploring, summarizing, and asking questions about a collection of sources. The limitation for serious writing work is that the result often becomes one large text artifact that is difficult to edit, restructure, and continue developing in a controlled way. If the user wants to change only one part of the argument, plan, or draft, the surrounding text and source-grounded reasoning can be hard to manage.

EditorLM is designed around that problem. It keeps the work in normal project files, separates planning from drafting, and lets the user revise any intermediate artifact before the agent continues. This follows the same logic as good software engineering: the agent should not immediately create the final product. It should first understand the assignment, inspect the available material, make a plan, expose that plan for review, and only then implement it. The same approach applies to high-quality legal, academic, and professional writing.

## Source Knowledge Base

EditorLM indexes the project's source folders before or during writing.

For large corpora, the user and Codex first create the Project Subject—such as the assignment, thesis, research question, role, side of a dispute, audience, and constraints—then the user selects it and EditorLM runs Source Processing before final writing. This source-processing capability—not generic chat—is the main advantage of EditorLM. It turns a source library into a durable, navigable project knowledge base that Codex can use efficiently across many threads and tasks.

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

EditorLM follows a reuse-first rule: it uses Codex for agent chat, threads, skill execution, edit proposals, approvals, and file writing; VS Code for Markdown editing and file management; and Git, when enabled, for persistent version history. EditorLM builds the differentiated Source Processing, retrieval, source-grounding, and workflow-guidance layer that those tools do not provide. Its workflow guidance consists of curated, editable Codex skill artifacts and optional shortcuts, not a separate skill runtime. A root-level `excluded/` folder keeps documents intentionally outside the active corpus; its contents are not processed or used as evidence unless the user explicitly asks.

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

The one additional capability EditorLM may expose is local semantic retrieval: it returns relevant normalized chunks with source pointers when a meaning-based search is useful. It does not open the source or return its passage for Codex.

### Embedding and storage boundary

Embeddings are the exception to the "Codex does the AI work" rule. EditorLM needs a dedicated embedding capability to make the corpus searchable by meaning. The MVP uses OpenAI `text-embedding-3-large` through the EditorLM embedding gateway, selected for high-quality English and non-English semantic retrieval. The provider boundary remains replaceable, and local models remain a later option rather than requiring users to download or run a large model in the first version.

When embeddings are produced in the cloud, only the text chunks needed for embedding are sent to that provider. The resulting numeric vectors, source metadata, summaries, and retrieval index are stored locally in the project. This preserves a local project knowledge base even if embedding computation happens remotely.

Codex's ChatGPT sign-in covers the agent-work path; it does not pay for hosted embedding calls. Before setting up an EditorLM project, the user also creates or signs in to an EditorLM account. During the invite-only beta, the account validates access and a free allowance; later, the same entry step can handle payment. EditorLM uses the account to authenticate a narrow embedding gateway, pays the embedding provider with its own server-side key, and returns vectors to the local project. The user never manages a separate embedding-provider account or API key. The gateway receives only the normalized chunks selected for embedding; the sources, summaries, and vectors remain local.

The intended commercial model is that the user signs in to Codex with their own eligible ChatGPT account and uses Codex directly for agent work, and also creates an EditorLM account for EditorLM-provided services. The MVP validates that service before charging; later EditorLM plans will charge for Source Processing and application value. EditorLM opens Codex's existing VS Code panel and guides the user through Codex's own sign-in experience; Codex owns, stores, and refreshes the user's authentication. EditorLM must never ask for the user's password or handle ChatGPT tokens.

EditorLM can also use capabilities that Codex already has, including converting project files between formats. For example, the agent can help turn Markdown drafts into Word documents, PowerPoint presentations, PDFs, or other deliverable formats, while keeping the source project files available for continued editing.

Because Codex supports plugins, EditorLM can grow through plugin-based workflows. Plugins can provide additional document tools, import/export formats, Source Processing steps, source connectors, citation tools, or domain-specific writing workflows without changing the core idea of the project.

## Packaging and Branding

EditorLM should begin as a normal VS Code extension. This is the fastest and simplest first stage: users who already have VS Code can install EditorLM, test the workflow, and give feedback while the core source-management, planning, drafting, and verification features mature.

After the extension proves the product, EditorLM can become a standalone desktop app. The standalone version would be based on Code - OSS, with the EditorLM extension bundled inside, so users can download one application and start working without manually installing VS Code and then installing the extension.

The staged roadmap is:

- **Stage 1: VS Code extension** — build and validate the core product inside existing VS Code.
- **Stage 2: guided installer or extension pack** — reduce setup friction by installing recommended settings, dependencies, and EditorLM project defaults.
- **Stage 3: standalone desktop app** — distribute a branded Code - OSS based application with EditorLM built in.

EditorLM can also have its own visual identity. In a normal extension, it can add its own activity-bar icon, sidebar, commands, webviews, document panels, colors, welcome screens, and workflow-specific UI. A custom VS Code-based app can go further by changing the app name, icon, default theme, startup screen, bundled extensions, menus, and product-specific settings.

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
Verify claims and citations
          ↓
Human/AI review
          ↓
Revise
```

Each stage produces persistent, editable files, for example:

```text
project_subject.md
planning/plan.md
article.md
review.md
```

The human can edit these files directly before asking the agent to continue.

## Example

A lawyer could place 80 judgments, pleadings, exhibits, and research papers in the `sources` folder and tell EditorLM:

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

EditorLM keeps the target design to three columns. The left sidebar keeps VS Code's native Explorer file tree visible and shows the separate EditorLM workflow section below it; Codex remains the normal right-side chat:

```text
┌────────────────┬───────────────────────────┬─────────────────┐
│ EXPLORER       │ DOCUMENT                  │ CODEX CHAT      │
│                │                           │                 │
│ sources/       │ article.md                │                 │
│  cases/        │                           │                 │
│  papers/       │ # 4. Fair Use             │ Current task    │
│                │                           │                 │
│ planning/      │ The court held that...    │                 │
│  plan.md       │                           │                 │
│  section4.md   │                           │                 │
│                │                           │                 │
│ draft/         │                           │                 │
│  article.md    │                           │                 │
│                │                           │ Ask Codex...    │
└────────────────┴───────────────────────────┴─────────────────┘
```

In the illustration, EditorLM uses its own section below the Explorer tree—not Codex chat and not a duplicate file tree. The panel shows project and processing status plus the short prompt that starts the next Codex session. Its only workflow button is **Set Up EditorLM Project**, which opens the local language setup and creates the project shell. Research, planning, drafting, review, verification, AI Source Processing, and embedding use Codex skills and local tools rather than panel controls. Codex ends every response with one clear next action for the user. EditorLM does not depend on adding controls to Codex's own view.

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
