---
name: source-summary
description: Create one navigable, context-aware source summary and a concise corpus description from current canonical text.
---

# Source Summary

## Expected outputs

- **Corpus description:** Write two or three sentences explaining what the source is about. This is the short summary shown in the corpus for meaningful source selection and search.
- **`GENERAL_SUMMARY.md`:** Create the initial combined source-summary document with three parts:
  1. **Document structure:** Put a compact, linked table of contents first. Give each meaningful chapter, witness, or equivalent division a descriptive Markdown heading in source order.
  2. **General summary:** Map the source's structure and locations, with a brief description of each division. Leave detailed content to the context summary.
  3. **Initial context summary:** Summarize the content relevant to the current Project Subject. Include all initially known contexts without repeating the source map or the same content.
- **Source references:** End every general or context-summary paragraph with implicit canonical references in the exact form `[L12]` or `[L12-L25]`. Never use a source path inside that reference or leave a summary paragraph uncited. For a PDF, add the original-page link returned for the cited range as well.
- **Later context:** When the Project Subject changes after initial completion, or the user asks for a focused additional summary, with user approval create the separate path derived from `summaryPaths.contexts` as `contexts/<id>.md`, and report it through `contextSummary` with its `id`, path, context, and completion under the current outer version. An explicit request for that summary already supplies approval. Preserve earlier context files. Without a focus, do not duplicate the general summary; ask what should differ.

## Read, link, and refresh

- Do not edit canonical text, source records, or `CORPUS_MAP.md` directly.
- Call `editorlm_get_source_processing_status` with `detail: "record"` for the one source. Write the combined document only at its returned `summaryPaths.combined`; use its returned `summaryPaths.contexts` pattern for a later context.
- Read current canonical text with `editorlm_read_source_text`. The tool returns numbered lines and a `version`; retain that version for metadata requests and citations.
- Group up to 20 selected citation lines or ranges in each `editorlm_get_source_line_metadata` call, with the retained version. Use the returned location only to add a PDF's original-page link; never infer a canonical reference from a source location or line number.
- If metadata reports a changed version, compare its returned `currentLineTexts` first. Use the returned location for the former range only as a starting point; if the passage moved, read nearby current text and search the current source for a distinctive phrase. Resolve metadata with the current range and version before replacing the paragraph's `[L…]` reference or PDF link. If it no longer matches, revise the paragraph from current text rather than retaining a stale citation.

## Unclear or illogical text

- Treat a material passage that is unclear, illogical, contradictory, or apparently wrong—including an OCR result that raises doubt—as a reason to return to Source Processing. Read the original through its source-review route and publish the required canonical-text correction through the appropriate EditorLM tool.
- If the item remains unclear, load `source.resolve-unclear`. Keep the gap visible; do not guess, conceal it, or wait for a later writing task.
- After canonical text changes, reread the affected numbered text, resolve its current source metadata, then refresh every affected description, summary paragraph, and source reference. Never repair only a summary.

## Exceptions

- **Law or regulation:** A valid waiver requires only the corpus description. It does not waive other source obligations.
  - Check `navigation.summaryRequirement` first and respect current user decisions. Classify only actual law or regulation text from canonical passages, not filenames; uncertainty leaves the summary required.
  - Record an agent waiver through `editorlm_update_source_record` as `summaryRequirement` with `status: "waived"`, `decidedBy: "agent"`, `reason: "law_default"`, an explanation, and `classification: {version, lineRanges}`. Reassess this content-based waiver when the source changes.
  - An explicit summary request revokes the waiver: record `status: "required"`, `decidedBy: "user"`, `reason: "user_decision"`, an explanation and the exact `userRequestQuote`, then summarize.
- **Approved medical task:** Load `medical-evidence-classification` and update `work/MEDICAL_EVIDENCE.md` alongside the source summary, using the user's chosen grouping. If not yet specified, ask for the grouping before organizing evidence; source summarization can continue. Keep `GENERAL_SUMMARY.md` as a source map; detailed medical content belongs in `MEDICAL_EVIDENCE.md`. This document is the medical-context output: in `GENERAL_SUMMARY.md`, add a `## Medical evidence index` link with the target `../../../../work/MEDICAL_EVIDENCE.md`; the classification skill records the reciprocal path in a hidden comment. Do not create an additional medical context section or `contexts/<id>.md`; preserve any existing one and add the evidence document alongside it. The record's `context: "Medical evidence classification"` label does not prescribe grouping by impairment. A genuinely non-medical later context still uses `contexts/<id>.md`. Medical sources alone do not activate this task. The summary document `work/MEDICAL_SUMMARY.md` follows classification under the classification skill's rules.

## Record the result

- Before the first reference check, register the summary path and read version through `editorlm_update_source_record` with `complete: false`.
- For an incomplete long summary, retain the exact marker `<!-- editorlm-summary-progress: L245 -->`, substituting the continuously covered final line, and record the summary with `complete: false`. Remove the marker only after checking coverage, then report its summary completion.
- Use `editorlm_update_source_record` and its MCP schema to record the description, returned summary path, completion, and any remaining limitation. Every saved source record refreshes the Corpus Map automatically.
- Report a source or summary complete only when its applicable obligations are complete. Embedding selection belongs to Embedding and is independent of this record.
