---
name: corpus
description: Cloud-managed workflow for maintaining the source-to-artifact corpus map. Use when a source becomes complete, changes, or needs corpus navigation.
---

# Corpus Map

## 1. Read

- Read selected ranges with `editorlm_read_source_text`; retain lines, locations and `version`.
- Add `query` for a phrase within the range. Follow `continuation`; never guess locations.

1. Read `CORPUS_MAP.md` to select sources; it includes incomplete sources.
2. Use `editorlm_get_source_processing_status` for state and the source `version`. Use `editorlm_get_source_record` only when one full record is needed; do not load the full registry.
3. Read [Registry fields and update example](../source-processing/references/corpus-map.md).
4. The map refreshes after registry changes. Do not edit it, add completion markers, or refresh on every read.
5. `Duplicate of:` marks identical original bytes using a registered source hash and an exact NFC path in a code span. It does not merge evidence or waive classification of each approved copy; see the shared map reference for hash eligibility.

- Search summary headings first; read the relevant chapter/topic sections, then their canonical line ranges.

## 2. Update one source

1. After reading, write a short content description. Submit it through `editorlm_update_source_record` with the version of the text read.
2. After review and the combined summary, submit `generalSummaryPath`, its context and `complete: true`.
3. If unresolved pages remain, report `complete: false`; retain the limitations in the summaries.
4. On stale-version rejection, recheck the source and affected work. Never replace the version merely to bypass rejection.
5. A refresh error does not undo the registry save. Report it; `editorlm_update_corpus_map` may retry generation without repeating source processing.

- Initial contexts belong together in the combined summary. Add a separate summary only for a later approved context after processing is complete.

## 3. Hand off

- Return to the calling skill; map updates need no separate approval.
- Embed the completed exact source scope under installation consent. An incomplete unrelated source does not block explicit completed-source embedding.
- For a direct corpus request, report readiness and the next unfinished action.

- Pass `source` to processing status before reading that source to verify its current version; unscoped polling returns registered versions only.
- Report summary edits again; readiness checks mark changed products stale in the registry and generated map.
