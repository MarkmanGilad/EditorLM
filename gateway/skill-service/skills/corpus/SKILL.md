---
name: corpus
description: Cloud-managed workflow for maintaining the source-to-artifact corpus map. Use when a source becomes complete, changes, or needs corpus navigation.
---

# Corpus Map

## 1. Read

1. Read `CORPUS_MAP.md` to select sources; it includes incomplete sources.
2. Read [Registry fields and update example](../source-processing/references/corpus-map.md); follow Navigation for source-status checks before reading.
3. Use `editorlm_get_source_processing_status` with `source` and `detail: "record"` when one full computed record is needed; default reads do not save readiness. Use `refresh: true` only to persist readiness changes; do not load the full registry.
4. The map refreshes after registry changes. Do not edit it, add completion markers, or refresh on every read.
5. `Duplicate of:` rules: see Navigation in the map reference.
6. Retain the returned source `version` and exact locations used.

## 2. Update one source

1. After reading, write a short content description. Submit it through `editorlm_update_source_record` with the version of the text read.
2. For a source requiring a summary, after review and the combined summary submit `generalSummaryPath`, its context and `complete: true`. For a source with a valid summary waiver, follow Summary policy in the map reference: report its description, current version and completion without summary paths, `context`, summary kind or hashes. Report completion only after the applicable source obligations are resolved.
3. If unresolved pages remain, report `complete: false`; retain the limitations in the summaries.
4. On stale-version rejection, recheck the source and affected work. Never replace the version merely to bypass rejection.
5. A refresh error does not undo the registry save. Report it; `editorlm_update_corpus_map` may retry generation without repeating source processing.
6. Follow “Update one source” and “Additional approved context” in the map reference for summary edits and later contexts.

## 3. Hand off

- Return to the calling skill; map updates need no separate approval.
- Follow the workflow's Embedding scope rule; a map update does not select sources for embedding. For selected incomplete sources, follow the map reference's canonical-text eligibility rule; keep pending reviews and summaries visible without blocking valid text.
- For a direct corpus request, report readiness and the next unfinished action.
