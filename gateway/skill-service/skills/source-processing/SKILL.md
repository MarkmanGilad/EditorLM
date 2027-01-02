---
name: editorlm-source-processing
description: Complete approved items left by EditorLM's automatic source conversion, record a concise source description, and continue the selected work. Automatic conversion is not approval for agent completion work.
---

# Source Processing

Use `editorlm-corpus` for saved state. Processing and review tools publish their own results. Use `editorlm_update_source_record` only for distinct agent-owned fields under its MCP schema. Never edit `CORPUS_MAP.md`.

## Approval

- A direct request to process one named existing source approves completion for that file only. Otherwise obtain approval for the specific files and actions. Automatic conversion alone grants no agent review or vision permission. External acquisition needs separate authorization.
- Reuse matching approvals. Record approved domains and source scope through `editorlm_update_source_record` before acting. Completion covers every missing item and required review in scope. Never sample, add files or ask again for individual items.

## Actions

1. Check `editorlm_get_source_processing_status` for outstanding sources, then with each approved exact path for details. Read `editorlm_get_source_review_queue` for that source.
2. Do not resubmit a source that is queued or processing. Follow Workflow's Complete approved source processing rule for conversion and OCR. For missing, failed or unusable results use the returned recovery action.
3. Read available canonical text before viewing originals. Inspect originals for required checks or unclear or missing information. Review every OCR-queued physical page and each independent mandatory visual item. Preserve selectable text, original locations and uncertainty. Reuse completed reviews of unchanged material unless asked to repeat them.
4. Follow each queue item and MCP contract. Use `editorlm_correct_source_text` for corrections, `editorlm_submit_source_page_review` for pages or visual items, `editorlm_complete_source_review` for OCR page completion and `editorlm_submit_source_coverage` for coverage. Use the applicable EditorLM tool. Only if none exists, use suitable local tools or code within scope, preserve originals and record results through EditorLM.
5. For unresolved items load `source.resolve-unclear`. Finish the other available items for that source before requesting specific missing information or a clearer original. Continue ready sources while waiting.

## Special cases

- **Recordings.** For every transcription request use the named provider for this file only or ask once, preference first (“לתמלל עם OpenAI או Azure?” / “Use OpenAI or Azure?”). Keep the `editorlm_transcribe_source` choice through consent and retries. Never transcribe for playback or reading. Only with a transcript, report provider and gaps. Offer `alternativeProvider` if returned (“תמללתי עם OpenAI. לנסות גם עם Azure?” / “Transcribed with OpenAI. Try Azure too?”). Comparisons require estimate approval.
- **Optional non-PDF visual review:** before proposing it, check whether a decision already exists.
- **Handwriting:** load `handwriting.transcription` before completing it or leaving it unresolved.
- **OCR review images:** use `editorlm_get_rendered_source_page` with the queue `viewRequest`, or `review` mode with the matching source, physical page and source hash. It returns an actual image from stored evidence or draws the unchanged original on demand. No separate image preparation or repeat OCR is needed. For `review_page_normalized` low-confidence regions, pass the returned crop together with the review rotation. Missing expected evidence is a technical gap; do not switch to a newer original.
- **OCR language:** use `languages: ["auto"]` for multilingual Azure OCR; a single supported hint forces that language. No language download or local fallback. Conversation language is independent.
- **Notebook:** never execute its cells.
- **PPTX:** take text and table values from canonical extraction; use rendering only for visual relationships, because its fidelity is limited.
- **Ambiguous legacy CSV encoding:** request an approved UTF-8 copy; do not guess an encoding or modify the original.

## Continue

- Finish every possible item in scope. Keep blockers open. For each source, even without visual items, read enough current canonical text to validate or publish a two- or three-sentence corpus description through `editorlm_update_source_record` before reporting aggregate completion. Reuse accurate descriptions and retain material limitations.
- Embedding and refresh run automatically for all usable canonical sources. Use `editorlm-embedding` for blockers. Continue the selected action under Workflow step 4 or follow steps 5–6 if none is selected.
