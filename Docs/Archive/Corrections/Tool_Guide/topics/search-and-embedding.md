> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Topic: embedding and semantic search

Load before quoting, embedding or searching. Modes and fields are in the `editorlm_quote_embedding`, `editorlm_embed_sources` and `semantic_search_sources` schemas; the workflow is in the Embedding skill.

## Scope and quotes

- For location-limited embedding, use `source_scopes` with every exact selected path and its current mapped locations. Omit the whole object only when every selected source is approved in full; otherwise give a fully approved source a `whole_source` entry beside the `source_locations` entries. Execution uses the saved quote scope, so no second scope argument is needed. A missing or obsolete location requires mapping, not a wider selection.
- Quote and execution reuse vectors only for identical provider text and model. Source and location metadata are updated separately, so moved passages need no provider call for unchanged text. Canonical edits recompute the affected chunks, including overlaps; completion rechecks the selected source versions and locations. A pending image interpretation does not exclude valid indexed text from the whole source, and stale vectors never bypass these checks.

## Eligibility and results

- Search reports results, searched paths, partial sources and exclusions. It excludes unregistered, missing, unusable or outdated indexed sources before limiting results and rechecks after the query; it never expands scope, saves readiness or deletes vectors. No eligible candidates means no results and no query embedding. Storage or corruption errors are failures, not ordinary exclusions.
- Current canonical text with valid locations, including unreviewed OCR, is eligible within an explicit scope without completed summaries or visual reviews. Read each result's `reviewState` and `reviewSuggestions`; neither indexing nor a match verifies text or closes a mandatory review. Follow Valid portions of sources and its per-writing-request notice. An exclusion does not authorize processing, fresh embedding or use of stale vectors. Results expose `sourceRevision` alongside current paths.
- `partialSources` with `approved_locations_only` means results cover only the indexed approved locations, not the whole source: retain that limitation and use each result's exact original locations. `missing_current_chunks` means some expected current chunks have no eligible indexed occurrence: surviving passages remain searchable, so neither treat the source as wholly excluded nor claim full coverage. Refresh only the already approved scope when appropriate; reusable paid vector inputs may repair missing occurrences without a new provider call, and the tool decides whether anything must be purchased.
