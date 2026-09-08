# Corpus map and registry updates

## Navigation

- Read `.editorlm/knowledge/corpus/CORPUS_MAP.md` to select sources.
- Search headings first when revisiting a long summary; read only the relevant sections, then their canonical line ranges.
- It lists registered originals, descriptions, status and available product links; a row is not proof of completion. Routine registration checks size/time. Use `editorlm_get_source_processing_status` for state and `version`: unscoped polling returns registered versions only without reading originals, so pass `source` before reading it to verify its current content version (`sourceSha256`, `canonicalTextSha256`, null before canonical text). Updates, processing and retrieval still verify content hashes.
- Do not edit generated Markdown or the registry. Use the update tool; it refreshes the map automatically.
- `Duplicate of:` identifies identical original bytes by a valid registered source hash that does not conflict with a recorded processed-source hash, even before successful conversion. Its code span contains the exact NFC representative path; it does not merge evidence or waive classification of each approved copy.

## Tool fields

- Read ranges per “Focused source reading” in the tool guide; retain `version`.
- After a correction, recheck affected content and references; edit only what changed and re-report the same file with the new version. Refresh the primary summary before later contexts.

- `editorlm_get_source_processing_status`: follow Navigation above for polling and checks before reading.
- `processing`: OCR running; poll status. `awaiting_review`: queue exists; continue review without restarting OCR.
- `canonically_complete`: reviewed text published, not necessarily ready for embedding. If `nextAction` points to `editorlm_get_source_unresolved_pages`, resolve the remaining gaps first; `unresolvedPages` gives their count (null when the count is unavailable). Otherwise finish summaries and report completion.
- `registered`: source registered; inspect its required processing route.
- `editorlm_project_status.registeredSources`: registered originals.
- `corpusMappedSources`: sources represented in the generated map, including incomplete sources.
- `processedSources` and `embeddableSources`: identical counts of current complete sources with valid canonical text, locations, description and combined summary, without unresolved gaps.
- `sourceProcessingComplete`: every registered source is complete and current.
- This whole-corpus count does not block an explicitly selected completed scope; search uses indexed sources, not unprocessed registrations.
- OCR progress comes from per-source status, not corpus counts. Explicit completed-source embedding remains available for a partial corpus.

## Update one source

- Context-summary IDs are ASCII: `[a-z0-9][a-z0-9-]{0,63}`. Both writers therefore sort these IDs identically; source paths use NFC Unicode code-point ordering.

1. Retain the `version` returned for the source you read; do not invent hashes.
2. Call `editorlm_update_source_record` with exact `source`, `version`, and only changed `fields`.
3. Allowed fields: `description`, `generalSummaryPath`, `context`, `complete`.
4. Set complete only after the approved source is reviewed and its combined summary covers the full text.
5. Technical paths, OCR state, hashes and other registry fields cannot be set by the agent.

Example fields (pass the source's returned version separately):

```json
{
  "description": "The hearing transcript records witness accounts and disputed dates.",
  "generalSummaryPath": ".editorlm/knowledge/documents/<slug>--<12hex>/GENERAL_SUMMARY.md",
  "context": "Current agreed Project Subject",
  "complete": true
}
```

- One finished combined summary is sufficient for primary completion.
- Use the exact `summaryPaths.combined` returned by the record tool; no summaries under `work/` and no shared files across sources.
- Completion requires a description, context (`general` without a subject), at least one bounded `[L1]`/`[L1-L2]` reference and no progress marker. The tool checks syntax and bounds; the agent checks coverage and meaning.
- A stale version requires rechecking affected material, not fetching a fresh key and resubmitting old findings.
- Report summary edits again through the update tool. Readiness checks invalidate a changed product's completion report and regenerate its map row as `stale`; the map alone is not a live content check.

## Resume a summary

- Register the summary path with the first `complete: false` report before checking references, so the checker knows its source and version.
- Report `complete: false`; end the file with one `<!-- editorlm-summary-progress: L245 -->` for the last continuously read and summarized line (`L0` initially), not the highest citation.
- Check `version` and resume with necessary overlap; recheck missing or unclear progress. The summary is the progress record; do not add a JSON coverage field.
- Before completion, check coverage and any pending context review, then remove the marker. Apply these rules to later context summaries too.
- If context changes mid-summary, record the pending context review in the partial summary and revisit earlier units before completion; update the description and registered contexts too.

## Additional approved context

- Get required source-specific paths from `editorlm_get_source_record.summaryPaths`.
- Only after initial processing is complete and a new context is approved, choose a lowercase ID (letters, digits, hyphens; at most 64 characters). Use `contexts/<id>.md`; check for an existing file before creating it.
- Preserve earlier summaries. A registered ID keeps its topic and path; resubmit the identical context text for the same ID.
- Report separately: `fields: {"contextSummary": {"id": "appeal", "path": "<source-summary-directory>/contexts/appeal.md", "context": "Approved appeal question", "complete": false}}` with the read `version`.
- Report `complete: true` inside `contextSummary` after finishing that summary. Optional context work does not control primary embedding readiness.
- Each additional context retains its own version and completion.
