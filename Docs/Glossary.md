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
| **Base document** | A preserved local starting artifact that supplies content, structure/style, or both. It is not evidence unless separately added to the source corpus. | A Markdown, DOCX, PPTX, PDF, image, or other usable file under `base/` or another user-named path. |
| **Example document** | A preserved local example of the desired output's structure, tone, depth, formatting, layout, or presentation style. It is not evidence. | One or more files under `examples/`. |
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
| **Global Processing** | Source-version work: text extraction, source locations, chunking, embeddings, corpus map, and general summaries. Stage 10 adds planned local OCR and agent-reviewed text to this workflow. | Reusable work for unchanged source files; its local portion begins during Basic Source Processing. |
| **Context Processing** | Codex work-context-specific summarization that creates high-recall context-directed summaries. It does not change the RAG index. | A plaintiff/defendant, thesis, audience, or task perspective. |
| **Project Subject** | Compact directional context created and approved by the user and Codex. Its prose body is one paragraph of 3–5 sentences and no more than 120 words, without headings, lists, sections, source summaries, background narrative, or detailed requirements. | `PROJECT_SUBJECT.md` directs context-sensitive work efficiently; developed requirements and decisions belong in original sources, `PLAN.md`, or another working artifact. |
| **Project map** | `docs/PROJECT_MAP.md`, the readable navigation entry point for Codex in an initialized EditorLM project. | Links the active Project Subject, corpus map, generated source knowledge, working-artifact folders, and skills. It is distinct from the Project Subject and from this repository's `Docs/Repository_Context.md`. |
| **Project-context skill** | The managed skill that helps Codex distill, draft, and obtain approval for the compact Project Subject. | It creates or updates `PROJECT_SUBJECT.md` before the first normal Source Processing run and prevents later workflow detail from accumulating there. |
| **Source-processing skill** | A guided-workflow skill that helps Codex assess whether source analysis is useful, recommend a scope, and obtain approval. | It follows `project-context`, uses visible project/status artifacts, and may be edited to waive approval. |
| **Embedding skill** | A managed skill that embeds completed or changed sources and supports semantic retrieval. | It uses exact processed-source paths and the standing installation consent, without later approval prompts. |
| **Corpus map** | A compact overview of the complete source collection and what each source contains. | Navigating a large corpus before opening original passages. |
| **General summary** | A context-neutral summary of one source’s structure, claims, evidence, terms, and likely uses. | `GENERAL_SUMMARY.md`. |
| **Context-directed summary** | A high-recall summary of one source created for a particular work context, including useful evidence, qualifications, counterarguments, and source locations. | Files in `task_summaries/`. |
| **Document map** | A compact routing file for one exceptionally long source. | Links Codex-created exact-text section files to their original page, paragraph, slide, sheet, row, or line ranges and later adds concise routing descriptions. |
| **Derived section** | An exact, ordered text range copied by Codex from one approved long source or its canonical extracted text. | Supports section-level reading and summarization without becoming a separate registered corpus source. |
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
| **Review and verify skill** | The short Codex workflow instruction that combines substantive review with checking claims and references against original sources. | It reviews the artifact, confirms that a checked reference identifies the intended source/location, and determines whether that material supports the nearby claim. |
| **Finalize skill** | The short Codex workflow instruction for creating a final delivery file after content approval and combined review/verification. | It preserves working/base/example files, creates the requested DOCX or PPTX with the approved capability, and visually checks the rendered result. |
| **Workflow guidance** | EditorLM's curated, optional sequence of Codex skills and project artifacts that helps a user turn a writing objective into reviewed results. | The short writing path is Plan, Draft, Review and Verify, Finalize; it never prevents free Codex use. |
| **Codex edit proposal** | Codex’s existing proposed file change and approval flow. | File-write review; EditorLM does not create a duplicate diff system. |

## Terms to avoid

| Avoid | Preferred term | Reason |
| --- | --- | --- |
| Preprocessing | Source Processing | Use “preprocessing” only in technical/internal discussion; the user-facing workflow is broader and staged. |
| Task-directed summary | Context-directed summary | The first summary is created from the selected initial work-context artifact, not only after a later task begins. |
| Outline skill / outline artifact | Plan skill / `planning/plan.md` | The plan contains the document outline and section structure. Do not create a separate default outline skill or outline document. |
| EditorLM chat session | Codex thread | Codex owns conversation history and threads. |
| Editable DOCX/PDF/PPTX | Working document, base document, or export deliverable | Markdown is the normal canonical working format. A preserved DOCX/PPTX base may be developed through a working copy; PDF remains a non-editable reference/export format. |
| Requirements | Project Subject | “Requirements” is too software-specific. The Project Subject captures only the compact direction for a writing project; detailed requirements belong in the original source or `PLAN.md`. |
