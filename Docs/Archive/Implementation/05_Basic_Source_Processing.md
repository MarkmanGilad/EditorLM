> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 5 — Processing Readable Text Sources

**Status:** **Finished and updated to the current combined-summary contract.** This is the implemented Codex-led Source Processing workflow for an approved scope of registered sources that are directly readable or supported by managed local conversion. Release evaluation is tracked in [Release Readiness](../Operations/Release_Readiness.md).

## Contents

Current correction: [Registry and Corpus](../Document_plan/implementation/01_Registry_and_Corpus.md), [Source Summaries](../Document_plan/implementation/03_Source_Summaries.md), and the managed Source Processing skill supersede the former manual-map, dual-summary and long-document splitting instructions. Processors retain content fingerprints; the agent reports permitted navigation fields through MCP; the corpus map is generated after registry saves. A source whose policy requires a summary has one combined `GENERAL_SUMMARY.md` for all initially known contexts. Optional later-context summaries require separate approval.

- [Goal](#goal)
- [Implementation boundary](#implementation-boundary)
- [Entry condition and approval](#entry-condition-and-approval)
- [Codex workflow](#codex-workflow)
- [Generated artifacts](#generated-artifacts)
- [Evidence-gap review](#evidence-gap-review)
- [What Stage 5 does not do](#what-stage-5-does-not-do)
- [Acceptance criteria](#acceptance-criteria)

## Goal

Turn approved, relevant sources into Codex-facing knowledge without building a separate chat, planner, or source-processing service. Codex reads directly readable originals or Stage 6 parsed text, then writes the summaries and navigation artifacts that make later planning and writing efficient.

This stage is the first implementation of the product's core advantage: the corpus is organized before the user asks Codex to rely on it for research, planning, or drafting.

## Implementation boundary

The original Stage 5 did **not** add a separate chat, planner, processing button or status UI. The current implementation exposes managed local processing and registry operations through EditorLM's MCP bridge while Codex remains responsible for source understanding and summary quality.

The main workflow implementation is the generated root `AGENTS.md`, the managed `editorlm-source-processing` skill loaded from the authenticated service, and the managed local tools. They tell Codex when to propose processing, how to obtain approval, which artifacts to create, how to report completion, and what next action to give the user. User customizations belong under `.editorlm/skills/user/`.

Acceptance requires both contract tests and a real agent session that follows the instructions, preserves originals, creates the expected artifacts after approval, and reports status truthfully.

## Entry condition and approval

Stage 4 must already have registered the source. For normal corpus assessment, Codex loads the managed `editorlm-source-processing` skill from the authenticated service, reads the Project Subject, source status and existing knowledge artifacts, then recommends the smallest useful scope and explains why.

The user may instead request processing of one existing named source. If this skips Project Definition or another recommended step, Codex briefly offers the normal route unless the user already chose to skip it. Once the user chooses direct processing, that instruction approves only the named source: Codex inspects only its registry record and required tool guidance, without assessing the corpus or unrelated sources.

For the first corpus run, Codex assesses the **complete registered corpus** using the Project Subject, user instructions, source paths, and filenames. It does not select or exclude a source merely because of its format. It lists sources that appear relevant and any it recommends postponing because their names/paths make them clearly unrelated. If a filename/path does not reveal relevance, Codex proposes reading that file; once read, it creates the normal summaries. The user may approve all proposed files, exclude selected sources/folders, or approve a narrower scope. Later runs normally cover only new or changed sources.

For a long approved source, Codex reads the single canonical text in bounded ranges and incrementally updates the same combined summary. The summary uses searchable chapter or topic headings and canonical line references. Partial work retains one version-bound continuous-progress marker; resumption checks the source version and preserves evidence crossing range boundaries. Before completion Codex verifies continuous full-source coverage and removes the marker. No persistent section files, section summaries, `DOCUMENT_MAP.md` or smart splitter are used.

For any approved file that requires conversion—HTML/HTM, RTF, CSV, Excel, PDF, DOCX, PPTX, notebook, or a supported text-heavy image—Codex first uses the documented managed converter or OCR route, resolves required coverage and visual review, then reads the canonical text and creates the same combined summary when policy requires it. Non-text images use the approved vision rule. Codex must not silently omit files, install software, or summarize unreviewed OCR text.

Codex must wait for explicit approval before processing a proposed scope. A direct instruction to process one named source is that approval. Assessment alone does not authorize extraction, package installation, web use, downloads, non-EditorLM provider calls, or environment changes; those external actions retain their separate approval boundaries.

## Codex workflow

For each approved source Codex:

1. Uses the registered canonical source text and exact locations; formats requiring conversion, OCR or visual review complete that managed route first.
2. Writes a short source description.
3. When the registered policy requires a summary, creates or refreshes one combined **Level B `GENERAL_SUMMARY.md`** containing source-wide navigation and every context known during initial processing.
4. For medical work, loads the medical classification skill and saves substantive entries to `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` after each summarized canonical range. Processing approval does not authorize `work/IMPAIRMENT_SUMMARY.md`.
5. Reports the description, version, summary path and completion through `editorlm_update_source_record`; the registry refreshes the generated corpus map.
6. Immediately performs automatic embedding for that exact completed source under the installation consent.
7. Tells the user what completed, what remains unresolved, and one clear next action.
8. When unreadable or incomplete pages prevent completion, records the unresolved items and uses the Resolve Unclear Sources workflow; it does not mark the source complete.

Codex uses the managed Source Processing skill and MCP tools for canonical text, locations, reviews and registry updates. It never edits canonical text, review records or the generated corpus map directly.

## Generated artifacts

Stage 5 follows the artifact paths in [Corpus Navigation and Knowledge Architecture](../Document_plan/Corpus_Navigation_and_Knowledge_Architecture.md):

```text
.editorlm/knowledge/
├─ corpus/
│  └─ CORPUS_MAP.md
└─ documents/
   └─ <source-artifact-id>/
      ├─ GENERAL_SUMMARY.md
      └─ contexts/
         └─ <context-id>.md    # optional later approved context
```

Initial processing creates one primary knowledge artifact for each source whose policy requires a summary:

1. **Level B — Combined summary:** `GENERAL_SUMMARY.md` contains searchable source-wide headings and all initially known contexts. It preserves supporting, contrary, qualifying and uncertain evidence, material normal results, measurements, changes over time, treatment response and canonical line references.
2. **Level C — Optional later-context summary:** `contexts/<context-id>.md` exists only for a context introduced after initial processing and approved by the user. It preserves the combined summary and does not control primary embedding readiness.

`CORPUS_MAP.md` connects all of those artifacts to the original file.

For directly readable document, code and configuration text, there is no duplicate parsed-text file: the original is already the readable Level-D source.

## Evidence-gap review

After Source Processing, Codex normally reviews whether the available evidence appears sufficient before planning or drafting. This is a focused agent review, not a separate application feature, knowledge layer, citation system, or verification engine. If the user requests later work directly, Codex recommends the review once and follows the user's choice without creating missing artifacts automatically.

Codex reads the Project Subject, Corpus Map, relevant summaries and current source status. Before describing evidence as missing, it compares registered sources with the exact per-source processing records and knowledge links in the Corpus Map. It considers whether a registered but unprocessed source may contain the required evidence; no Markdown corpus completion marker is authoritative.

During this review, Codex uses only an unprocessed source's path, filename, type, and registration or processing status. It does not read or process the source automatically. If the source may be relevant, Codex explains that briefly and offers to process it through the normal Source Processing approval flow.

If no registered source appears likely to contain the evidence, Codex asks the user to add the missing source, explicitly authorize a focused web search, or proceed without it. It does not search, download, process a source, or rely on external material without the required approval. Any accepted limitation remains explicit. The same rule applies if a new material gap appears during planning, drafting, review, or verification.

## What Stage 5 does not do

- It does not convert or read source content merely because a file was registered. Supported binaries enter the managed conversion/OCR route only within approved Source Processing scope.
- It does not create multiple initial summaries, persistent section files, section summaries or a separate document map.
- It does not create or update `work/IMPAIRMENT_SUMMARY.md` or a medical argument from processing approval alone.
- It does not use the web, download material, or fill evidence gaps without asking the user.
- It does not install dependencies as part of assessment or processing unless the user separately approves that environment change.

## Acceptance criteria

- For an approved source whose policy requires a summary, Codex creates one combined `GENERAL_SUMMARY.md` in the documented location and the generated corpus map links it.
- Codex never processes a source merely because it was added or because the user typed **Assess Source Processing**.
- The user can approve a narrow scope and see exactly which sources were processed.
- A direct named-source request processes only that registered source and does not trigger a corpus-wide assessment.
- For an initial corpus run, Codex recommends all registered readable-text sources but lets the user exclude any source or folder before processing begins.
- Each approved source receives a description and exact version-bound completion record; a partial or merely assessed source does not. A valid law/regulation waiver omits only the summary.
- Codex preserves the original source and opens it again when verifying an important claim, quotation, or conclusion.
- A context introduced after initial processing creates a separate context summary only with user approval, without recreating the unchanged combined summary or embeddings.
- A long source is read in canonical ranges while the same combined summary is updated incrementally; completion requires continuous full-source coverage and no progress marker, without section artifacts.
- In an approved medical task, substantive evidence-index entries are saved after each summarized canonical range and reconciled before classification completion.
- Each completed source is embedded automatically before processing is reported finished.
- Before reporting missing evidence, Codex considers potentially relevant registered-but-unprocessed sources without reading them automatically and offers approved processing when appropriate.
- If the evidence is not present locally, Codex asks the user to add it, approve a focused web search, or continue with the limitation.
- The final Codex response identifies the next useful user action.
