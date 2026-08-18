# EditorLM Glossary

## Contents

- [Project and files](#project-and-files)
- [Source processing and knowledge](#source-processing-and-knowledge)
- [Codex workflow](#codex-workflow)
- [Terms to avoid](#terms-to-avoid)

## Project and files

| Preferred term | Definition | Use it for |
| --- | --- | --- |
| **EditorLM project** | A normal local workspace containing source files, knowledge artifacts, planning files, and Markdown working documents. | The folder the user opens and initializes. |
| **Working document** | A Markdown file that the user and Codex directly plan, draft, review, and revise. | Files in `planning/` and `draft/`. |
| **Export deliverable** | A DOCX, PDF, PPTX, or other output created from a working document. It is not the primary editable artifact. | Final sharing or submission formats. |
| **Source file** | Input material used as evidence or research, such as a PDF, DOCX, PPTX, Markdown file, text file, or image. | Files under `sources/` and their subfolders. |
| **Excluded documents folder** | Root-level `excluded/`, a user-managed holding folder for documents deliberately outside the active source corpus. | Keep materials that should remain in the project but must not be processed, indexed, summarized, or treated as evidence unless the user explicitly asks. Moving a file into `sources/` makes it eligible again; exclusion is not a persisted processing state. |
| **Knowledge artifact** | A readable, generated file that helps Codex and the user understand the corpus, such as a corpus map or summary. | Files under `knowledge/`. |

## Source processing and knowledge

| Preferred term | Definition | Use it for |
| --- | --- | --- |
| **Source Processing** | The staged workflow that turns source files into searchable, source-grounded project knowledge. It has automatic local Basic Source Processing and user-approved AI Source Processing. | The overall feature name. |
| **Basic Source Processing** | Fast local ingestion after a supported source is added or changed: format detection, readable-text validation/extraction where supported, source locations, and internal status records. It makes no AI or provider request. | Automatic local preparation. |
| **AI Source Processing** | The user-approved, Codex-led source analysis and summarization run. | Codex proposes the smallest useful scope; it does not run until the user approves. |
| **Global Processing** | Source-version work: text extraction, source locations, chunking, embeddings, corpus map, and general summaries. Dedicated OCR is a later extension to this workflow. | Reusable work for unchanged source files; its local portion begins during Basic Source Processing. |
| **Context Processing** | Codex work-context-specific summarization that creates high-recall context-directed summaries. It does not change the RAG index. | A plaintiff/defendant, thesis, audience, or task perspective. |
| **Project Subject** | The editable Markdown project artifact created and refined by the user and Codex. It records the starting topic, objective, question or thesis, role/perspective, audience, constraints, and issues to explore. | The selected Project Subject directs the first Source Processing run; it is normally `planning/project_subject.md`, not a custom EditorLM form. |
| **Project map** | `docs/PROJECT_MAP.md`, the readable navigation entry point for Codex in an initialized EditorLM project. | Links the active Project Subject, corpus map, generated source knowledge, working-artifact folders, and skills. It is distinct from the Project Subject and from this repository's `Docs/Repository_Context.md`. |
| **Project-context skill** | The first guided-workflow skill. Codex uses it with the user to create or refine the Project Subject. | It normally creates or updates `planning/project_subject.md` before the first Source Processing run. |
| **Source-processing skill** | A guided-workflow skill that helps Codex assess whether source analysis is useful, recommend a scope, and obtain approval. | It follows `project-context`, uses visible project/status artifacts, and may be edited to waive approval. |
| **Embedding skill** | A guided-workflow skill that lets Codex decide whether semantic retrieval is useful after summaries exist. | It proposes a processed-source scope and requires approval before running an embedding tool, unless the user changes the skill. |
| **Corpus map** | A compact overview of the complete source collection and what each source contains. | Navigating a large corpus before opening original passages. |
| **General summary** | A context-neutral summary of one source’s structure, claims, evidence, terms, and likely uses. | `GENERAL_SUMMARY.md`. |
| **Context-directed summary** | A high-recall summary of one source created for a particular work context, including useful evidence, qualifications, counterarguments, and source locations. | Files in `task_summaries/`. |
| **Semantic retrieval index** | The local embedding/vector data used to locate source passages by meaning. It is not a duplicate keyword-search system. | Internal state in `.editorlm/`. |
| **EditorLM account** | The account used to authenticate a user to EditorLM-provided external services. It is separate from the user’s ChatGPT/Codex account. | Authentication to the MVP embedding gateway and later EditorLM plans. |
| **EditorLM embedding gateway** | The narrow EditorLM server service that authenticates an EditorLM account, sends a chunk batch to the embedding provider using an EditorLM-owned key, and returns vectors to the local extension. | The only planned MVP hosted service; it does not store the corpus or local vectors. |
| **Source link** | A link from a response or working document to the exact supporting source file and location. | Evidence and verification. |
| **Conversation language** | The language Codex uses when speaking with the user and interpreting ordinary prompts in this project. | Set during initialization; English by default. |
| **Artifact language** | The language Codex uses for new or substantially rewritten project Markdown artifacts. | Set independently from conversation language; English by default. |
| **Processing scope** | The selected set of source files to process: new/changed files, full corpus, folder, or individual files. | Source Processing controls. |

## Codex workflow

| Preferred term | Definition | Use it for |
| --- | --- | --- |
| **Codex thread** | A Codex-managed conversation and work history. | Conversations; do not call this an EditorLM session. |
| **Codex IDE extension** | The VS Code extension `openai.chatgpt`, which provides Codex's existing sidebar and chat experience. | A required EditorLM dependency; EditorLM installs or activates it and opens its sidebar, but does not own its chat or sign-in flow. |
| **Plan skill** | The reusable Codex workflow instruction that creates a plan containing the document outline and section structure. | It creates or revises `planning/plan.md`, either after research or directly when the user already knows what to write. |
| **Verify skill** | The reusable Codex workflow instruction for checking references and substantive claims against original sources. | It confirms that a reference identifies the intended source and location, then determines whether that material supports the nearby claim. |
| **Workflow guidance** | EditorLM's curated, optional sequence of Codex skills and project artifacts that helps a user turn a writing objective into reviewed results. | The guided path from Project Subject through research and/or planning, drafting, review, and verification; it never prevents free Codex use. |
| **Codex edit proposal** | Codex’s existing proposed file change and approval flow. | File-write review; EditorLM does not create a duplicate diff system. |

## Terms to avoid

| Avoid | Preferred term | Reason |
| --- | --- | --- |
| Preprocessing | Source Processing | Use “preprocessing” only in technical/internal discussion; the user-facing workflow is broader and staged. |
| Task-directed summary | Context-directed summary | The first summary is created from the selected initial work-context artifact, not only after a later task begins. |
| Outline skill / outline artifact | Plan skill / `planning/plan.md` | The plan contains the document outline and section structure. Do not create a separate default outline skill or outline document. |
| EditorLM chat session | Codex thread | Codex owns conversation history and threads. |
| Editable DOCX/PDF/PPTX | Working document / export deliverable | Markdown is the editable working format; these formats are source files or exports. |
| Requirements | Project Subject | “Requirements” is too software-specific. The Project Subject captures the theme, idea, purpose, perspective, and constraints for a writing project. |
