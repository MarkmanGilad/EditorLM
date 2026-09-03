---
name: corpus
description: Cloud-managed workflow for maintaining the source-to-artifact corpus map. Use when a source becomes complete, changes, or needs corpus navigation.
---

# Corpus Map

## 1. Read

1. Open `.editorlm/knowledge/corpus/CORPUS_MAP.md`.
2. Read [Corpus map schema](../source-processing/references/corpus-map.md).
3. Use exact registered `sources/...` paths.
4. Preserve entries for unrelated sources.

## 2. Update one source

1. Link: original, `parsed-text.txt`, `location-map.json`, `GENERAL_SUMMARY.md`, and `task_summaries/PROJECT_SUBJECT.md`.
2. Set `Status: complete` only after review and both summaries are complete.
3. Add `editorlm_source_processed: sources/...` only for a complete source.
4. For unresolved pages: record page numbers, set incomplete status, and omit the processed marker.

## 3. Complete the corpus

1. Add `editorlm_source_processing: complete` only when every in-scope source is complete.
2. Otherwise leave the corpus-wide marker absent.
