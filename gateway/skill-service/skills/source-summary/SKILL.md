---
name: editorlm-source-summary
description: Create or refresh selected internal source summaries from current canonical text, with navigable structure, context and a concise corpus description.
---

# Source Summary

## Selected scope

- Use this skill for the internal evidence summaries the user selected. If the sources are not specified, propose a useful scope and obtain the user's choice.
- Record the selected source scope and contexts through `editorlm_update_source_record.fields.approval` with `domains` including `summary`, the user's maintenance choice and request quote. Reuse a matching recorded approval. Keep the artifacts at the returned internal summary paths under `.editorlm/knowledge/`.

## Expected outputs

- **Corpus description:** Reuse the current accurate two- or three-sentence description or update it from the canonical text read for the selected summary. It supports meaningful source selection and search.
- **`GENERAL_SUMMARY.md`:** Create the initial combined source-summary document with three parts:
  1. **Document structure:** Put a compact, linked table of contents first. Give each meaningful chapter, witness, or equivalent division a descriptive Markdown heading in source order.
  2. **General summary:** Map the source's structure and locations, with a brief description of each division. Leave detailed content to the context summary.
  3. **Initial context summary:** Summarize the content relevant to the current Project Subject. Include all initially known contexts without repeating the source map or the same content.
- **Source references:** End every general or context-summary paragraph with `[L12]` or `[L12-L25]`; paragraph references carry no source path or original-page link. Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` header mapping the source path to its full returned version. Preserve table-of-contents links within the summary and navigation links to the medical evidence index.
- **Later context:** When the Project Subject changes after initial completion, or the user asks for a focused additional summary, with user approval create the separate path derived from `summaryPaths.contexts` as `contexts/<id>.md`, and report it through `contextSummary` with its `id`, path, context, and completion under the current outer version. An explicit request for that summary already supplies approval. Preserve earlier context files. Without a focus, do not duplicate the general summary; ask what should differ.

## Read, link, and refresh

- Do not edit canonical text, source records, or `CORPUS_MAP.md` directly.
- Call `editorlm_get_source_processing_status` with `detail: "record"` for the one source. Write the combined document only at its returned `summaryPaths.combined`; use its returned `summaryPaths.contexts` pattern for a later context.
- Read current canonical text with `editorlm_read_source_text`. The tool returns numbered lines and a `version`; retain that version for metadata requests and citations.
- Summary line references need no metadata lookup; write them directly from the canonical lines read.

## Unclear or illogical text

- Treat a material passage that is unclear, illogical, contradictory, or apparently wrong—including an OCR result that raises doubt—as a reason to return to Source Processing. Read the original through its source-review route and publish the required canonical-text correction through the appropriate EditorLM tool.
- If the item remains unclear, load `source.resolve-unclear`. Keep the gap visible; do not guess, conceal it, or wait for a later writing task.
- **Stale summary:** when the source or its canonical text changes, the registry marks the combined summary and every context summary `stale`. Start from the existing summary and keep content and structure that remain accurate; refresh the rest against the current canonical text, including every `[L…]` reference and the version header, then register, check and record it as under `Record the result`. A summary refresh alone does not authorize updating an existing work document, including the medical classification document. Never repair only a summary when the canonical text itself needs correction.

## Selected medical outputs

- **Source summaries and medical classification selected together:** Use `editorlm-medical-evidence-classification` for the configured `Medical evidence` path with the user's chosen grouping. Ask for grouping if needed; source summarization can continue. Keep `GENERAL_SUMMARY.md` as a source map and the detailed medical context in the medical classification document. Under the source summary's `## Medical evidence index`, link relatively to the configured `Medical evidence` path; classification records the reciprocal hidden link. Preserve any existing medical-context summary. The record's `context: "Medical evidence classification"` label does not prescribe grouping by impairment. A genuinely non-medical later context still uses `contexts/<id>.md`. Create an integrated medical summary when that output is selected, under the classification skill's summary route.

## Record the result

- Before the first reference check, register the summary path and read version through `editorlm_update_source_record` with `complete: false`.
- Run `editorlm_check_references` only after registering the read version; resolve failures and report stale or unchecked items, then report completion. This checks references, not claim support.
- For an incomplete long summary, retain the exact marker `<!-- editorlm-summary-progress: L245 -->`, substituting the continuously covered final line, and record the summary with `complete: false`. Remove the marker only after checking coverage, then report its summary completion.
- Use `editorlm_update_source_record` and its MCP schema to record the description, returned summary path, completion, and any remaining limitation. Every saved source record refreshes the Corpus Map automatically.
- Report a source or summary complete only when its applicable obligations are complete. Embedding selection belongs to Embedding and is independent of this record.
