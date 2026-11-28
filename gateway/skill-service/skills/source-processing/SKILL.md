---
name: editorlm-source-processing
description: Complete approved items left by EditorLM's automatic source conversion, record a concise source description, and continue the selected work. Automatic conversion is not approval for agent completion work.
---

# Source Processing

EditorLM automatically converts every supported registered source. This skill completes the items left after that conversion, within the approved scope. It never edits `CORPUS_MAP.md`. The processing and review tools publish their own source-record state; use `editorlm_update_source_record` only for a distinct agent-owned record publication and follow its MCP schema. Every saved registry change refreshes the map automatically. Corpus is the agent-facing authority for corpus state and navigation.

## Approval

- Automatic conversion does not give the agent permission to review a source, use agent vision, install an OCR language, or acquire external material. Those actions require the user's approval of the processing scope.
- Before Source Processing, the user approves the specific source files to process.
- Before starting work, record the user's approved domains and source scope through `editorlm_update_source_record`. A source-completion request selects completion. Reuse an existing matching approval; do not ask again for approval already given.
- User approval to process a source covers every missing item and required review. Do not sample pages, ask again for each item, or add other source files.

## Actions

1. Call `editorlm_get_source_processing_status` to get the list of sources that need completion.
2. For each source, call `editorlm_get_source_processing_status` with its exact path to get its details, then call `editorlm_get_source_review_queue` to get its list of missing items.
3. If a source has no conversion result or reports a recoverable conversion failure, use its returned EditorLM recovery action. Do not resubmit a source that is queued or processing. For every source format, read the available canonical text before opening or rendering the original. If conversion or OCR is queued or running, wait for that source and continue other ready sources in parallel. Use originals only for required verification or information absent or unclear in the canonical text; if conversion fails or produces no usable text, follow its recovery action. Do not repeat a completed review of unchanged content unless the user asks.
4. Try to complete every missing item by visually checking its relevant source page, image, or document element. Use `editorlm_correct_source_text` for a text correction, `editorlm_submit_source_page_review` for a page or visual item, `editorlm_complete_source_review` to complete OCR page review, and `editorlm_submit_source_coverage` for coverage. Follow the applicable MCP description and returned queue item. Do not use Python or custom code when an EditorLM tool exists for the action. Otherwise, use a suitable local tool or local code only within the approved scope, without changing the original, and record the result through EditorLM.
5. If you cannot resolve an item, load `source.resolve-unclear`, finish every other available item for that source, then make one focused request to the user for the missing completion or a clearer original. Continue other ready sources while waiting.

## Special cases

- **Optional non-PDF visual review:** before proposing it, check whether a decision already exists.
- **Handwriting:** load `handwriting.transcription` before completing it or leaving it unresolved.
- **OCR review images:** use `editorlm_get_rendered_source_page` with the queue `viewRequest`, or `review` mode with the matching source, physical page and source hash. It returns an actual image from stored evidence or draws the unchanged original on demand. No separate image preparation or repeat OCR is needed. For `review_page_normalized` low-confidence regions, pass the returned crop together with the review rotation. Missing expected evidence is a technical gap; do not switch to a newer original.
- **Missing OCR language:** offer `editorlm_add_ocr_language` for the source language and wait for native approval. The source language does not follow the conversation language.
- **Audio or video:** use `editorlm_transcribe_source`; only the audio track is transcribed. The user reads and corrects the transcript in `work/transcripts/`; keep each line's `[#id time]` prefix. Cite time ranges as returned. Report remaining gaps from the result. Use another provider only when the user asks to compare: show the returned estimate, then repeat with `confirm_cost` after approval. A comparison in `work/transcripts/compare/` is never evidence until the user selects it with `editorlm_select_active_transcript`. Change the default provider with `editorlm_set_transcription_provider` only on request.
- **Notebook:** never execute its cells.
- **PPTX:** take text and table values from canonical extraction; use rendering only for visual relationships, because its fidelity is limited.
- **Ambiguous legacy CSV encoding:** request an approved UTF-8 copy; do not guess an encoding or modify the original.
- **An item that remains unclear after visual checking:** load `source.resolve-unclear`.

## Continue

- Continue Source Processing until no approved source needs completion.
- For each source in the approved completion scope, read enough current canonical text to create or validate a two- or three-sentence corpus description, including a source with no visual-review items. Reuse a current accurate description or publish it through `editorlm_update_source_record` before reporting aggregate source completion. Preserve material limits and outstanding obligations.
- Embedding and refresh run automatically for all usable canonical sources, independently of agent checks. Use `editorlm-embedding` for readiness or blockers. Continue the selected action under Workflow step 4; report failed sources and continue supported work without another choice question. If no output is selected, use Workflow steps 5–6.
