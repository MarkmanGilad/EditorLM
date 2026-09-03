---
name: corpus
description: Cloud-managed workflow for maintaining the source-to-artifact corpus map. Use when a source becomes complete, changes, or needs corpus navigation.
---

# Corpus Map

## 1. Read

1. Call `editorlm_update_corpus_map`; it creates or refreshes the generated map from the canonical registry.
2. Read [Corpus map schema](../source-processing/references/corpus-map.md).
3. Use the returned exact registered `sources/...` paths.
4. Do not edit `CORPUS_MAP.md` directly.

## 2. Update one source

1. Link: original, `parsed-text.txt`, `location-map.json`, `GENERAL_SUMMARY.md`, and `task_summaries/PROJECT_SUBJECT.md`.
2. Set `Status: complete` only after review and both summaries are complete.
3. Add `editorlm_source_processed: sources/...` only for a complete source.
4. For unresolved pages: record page numbers, set incomplete status, and omit the processed marker.

## 3. Complete the corpus

1. Add `editorlm_source_processing: complete` only when every in-scope source is complete.
2. Otherwise leave the corpus-wide marker absent.
