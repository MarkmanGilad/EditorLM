# EditorLM

**EditorLM** is a VS Code extension for **AI-assisted, source-grounded document creation**. Its goal is to bring a Codex-style project workflow to complex writing tasks such as legal petitions, case summaries, academic papers, research reports, and other documents built from large collections of source material.

Instead of treating AI writing as a single chat conversation, EditorLM treats a document as a **project that is researched, planned, written, reviewed, and revised over time**.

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
├── knowledge/
│   └── source summaries
│
├── planning/
│   ├── requirements.md
│   ├── outline.md
│   └── writing_plan.md
│
└── draft/
    └── article.md
```

VS Code remains the **editor and file-management environment** in the first product stage, while EditorLM is the project layer that owns the document workflow, source organization, research, planning, drafting, and verification.

## Relationship to NotebookLM

Google NotebookLM is useful for exploring, summarizing, and asking questions about a collection of sources. The limitation for serious writing work is that the result often becomes one large text artifact that is difficult to edit, restructure, and continue developing in a controlled way. If the user wants to change only one part of the argument, outline, or draft, the surrounding text and source-grounded reasoning can be hard to manage.

EditorLM is designed around that problem. It keeps the work in normal project files, separates planning from drafting, and lets the user revise any intermediate artifact before the agent continues. This follows the same logic as good software engineering: the agent should not immediately create the final product. It should first understand the assignment, inspect the available material, make a plan, expose that plan for review, and only then implement it. The same approach applies to high-quality legal, academic, and professional writing.

## Source Knowledge Base

EditorLM indexes the project's source folders before or during writing.

For large corpora, EditorLM runs a preprocessing workflow before the user asks for final writing. The pipeline is:

```text
Source files
    ↓
Text extraction
    ↓
Document analysis
    ↓
Structured summaries
    ↓
Semantic chunking
    ↓
Embeddings
    ↓
Vector database
```

The original sources remain available alongside the summaries and embeddings.

This gives the AI two levels of knowledge:

- **Corpus-level understanding** — summaries help determine what each document contains and which sources are relevant.
- **Precise evidence retrieval** — the original text can be retrieved when the agent needs to support a particular statement, quotation, citation, or legal argument.

The agent therefore does not need to load every source into its context window.

After preprocessing, the user can work with Codex through ordinary prompts. The prompts can be open-ended, because the agent already has access to the summarized and embedded project knowledge base. EditorLM can also propose reusable writing skills and prompt patterns, such as making a plan, creating an outline, listing issues, comparing sources, drafting a section, reviewing a section, or translating between languages. A user could write instructions in one language and ask for the resulting document, outline, or presentation in another.

## Codex Agent

EditorLM uses the Codex agent as its reasoning and execution engine.

Instead of simply sending a prompt to an LLM and receiving text, EditorLM gives the agent access to the document project and specialized research tools.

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

EditorLM can expose document-specific tools such as:

```text
search_sources(query)

read_source(source_id, location)

get_source_summary(source_id)

find_support(claim)

find_counterarguments(claim)

list_sources()

verify_citation(citation)
```

The Codex agent decides when these tools are necessary while performing a task.

EditorLM can also use capabilities that Codex already has, including converting project files between formats. For example, the agent can help turn Markdown drafts into Word documents, PowerPoint presentations, PDFs, or other deliverable formats, while keeping the source project files available for continued editing.

Because Codex supports plugins, EditorLM can grow through plugin-based workflows. Plugins can provide additional document tools, import/export formats, preprocessing steps, source connectors, citation tools, or domain-specific writing workflows without changing the core idea of the project.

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
Understand the assignment
          ↓
Analyze source corpus
          ↓
Create document plan
          ↓
Create outline
          ↓
Human review
          ↓
Create section/paragraph plan
          ↓
Human review
          ↓
Research relevant sources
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
requirements.md
outline.md
section_3_plan.md
article.md
review.md
```

The human can edit these files directly before asking the agent to continue.

## Example

A lawyer could place 80 judgments, pleadings, exhibits, and research papers in the `sources` folder and tell EditorLM:

> Prepare an outline for a response to the motion. Do not draft the response yet.

EditorLM first analyzes and searches the source collection and creates:

```text
planning/outline.md
```

The lawyer reviews and modifies the outline.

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

EditorLM adds its own sidebar while retaining VS Code's normal editor:

```text
┌────────────────┬───────────────────────────┬─────────────────┐
│ FILES          │ DOCUMENT                  │ EDITORLM        │
│                │                           │                 │
│ sources/       │ article.md                │ Sources: 82 ✓   │
│  cases/        │                           │                 │
│  papers/       │ # 4. Fair Use             │ Current task    │
│                │                           │                 │
│ planning/      │ The court held that...    │ [Research]      │
│  outline.md    │                           │ [Plan]          │
│  section4.md   │                           │ [Draft]         │
│                │                           │ [Review]        │
│ draft/         │                           │ [Verify]        │
│  article.md    │                           │                 │
│                │                           │ Ask EditorLM... │
└────────────────┴───────────────────────────┴─────────────────┘
```

## Main Principle

EditorLM is **not another RAG chatbot**.

It combines:

- **VS Code** — editor and project/file environment
- **Codex** — autonomous agent and reasoning
- **RAG** — persistent knowledge of the complete source collection
- **EditorLM** — document workflow, source management, planning, verification, and user interface

The result is essentially:

> **An IDE for documents — bringing the project-based, agentic workflow of AI coding tools to research-intensive writing.**

The key differentiator is that the AI does not merely answer questions about sources or generate a document in one step. It helps the user **develop the document as a structured project**, while the user remains able to inspect, edit, approve, reject, and revise every intermediate and final artifact.
