# Corpus map schema

## Path

`.editorlm/knowledge/corpus/CORPUS_MAP.md`

## Tool fields

```json
{
  "editorlm_get_source_processing_status": {
    "processing": "OCR is running; poll this tool",
    "awaiting_review": "OCR artifacts and queue exist; review queue, do not restart OCR",
    "canonically_complete": "reviewed text was published",
    "registered": "registered metadata only",
    "failed": "last managed operation failed"
  },
  "editorlm_project_status": {
    "registeredSources": "registered originals",
    "processedSources": "legacy alias of corpusMappedSources; not OCR progress",
    "corpusMappedSources": "paths represented in CORPUS_MAP.md",
    "sourceProcessingComplete": "true only with corpus-wide completion marker",
    "embeddableSources": "complete mapped sources with valid text and locations"
  }
}
```

`processedSources: 0` does not mean OCR was erased. An `awaiting_review` source has OCR artifacts even when `processedSources` and `embeddableSources` are zero.

## Source entry

```markdown
## Processed Sources

### sources/path/to/source.pdf
- Original: [Open](../../../sources/path/to/source.pdf)
- Canonical text: [Open](../../processed/<artifact-id>/parsed-text.txt)
- Source locations: [Open](../../processed/<artifact-id>/location-map.json)
- General summary: [Open](../documents/<artifact-id>/GENERAL_SUMMARY.md)
- Project-subject summary: [Open](../documents/<artifact-id>/task_summaries/PROJECT_SUBJECT.md)
- Status: complete
- editorlm_source_processed: sources/path/to/source.pdf
```

## Field meaning

| Field | Meaning | Add when |
| --- | --- | --- |
| Original | immutable evidence file | always |
| Canonical text | reviewed local readable text | after conversion or review |
| Source locations | text-to-original location map | after conversion or review |
| General summary | neutral navigation summary | after canonical text |
| Project-subject summary | task-directed summary | after canonical text |
| Status | `complete` or `incomplete — unresolved pages: <numbers>` | always |
| `editorlm_source_processed` | exact per-source embedding eligibility marker | only when complete |

## Rules

1. Use the exact registered `sources/...` path.
2. Use the existing artifact ID; do not invent one.
3. Link the original, canonical text, locations, and both summaries.
4. Add `editorlm_source_processed` only after all fields are present and no review items remain.
5. For unresolved pages: set `Status: incomplete — unresolved pages: <numbers>` and omit `editorlm_source_processed`.
6. Add `editorlm_source_processing: complete` only when every in-scope source is complete.
