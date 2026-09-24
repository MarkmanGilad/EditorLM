> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# EditorLM Tool Policy and Topic Index

MCP descriptions and schemas define purpose, parameters, values and results. Read them before a call; do not infer field shapes here. The active skill defines the method. This policy holds shared rules and names the topic required for a format-dependent action.

## Shared policy

- Use EditorLM tools only for managed work. Never run or edit managed scripts, call the gateway, or ask the user to repair access through commands or configuration.
- Copy the returned `version` unchanged into every correction, navigation, coverage or review request. After publication use its new version; a rejected old version requires rereading the affected scope.
- If `editorlm_read_source_text` returns `truncated: true`, continue with its returned `continuation` unchanged. Do not reconstruct host-truncated output or repeat a state-changing call.
- For writing, review and research, rely only on `editorlm_read_source_text` and `editorlm_get_rendered_source_page`. A file under `sources/` opened with host tools is not evidence. Local search may locate a passage, but reread it with its current version. Use `editorlm_get_source_line_metadata` with that version and the cited line range for exact locations. Request `detail: "links"` when only the original location and link are needed; use the default `full` mode for review or provenance. Never invent a location, load the full location map, write a replacement lookup or guess unreadable text.
- Cite an original PDF page only with `locations[].link` returned by `editorlm_get_source_line_metadata`. Never construct, guess or rewrite links, or scan documents to upgrade them. When metadata reports `versionStatus: "changed"`, cite only after comparing its `currentLineTexts` with the text previously read; the returned link belongs to the current version.
- Approval is recorded, never inferred. Artifacts, status, index entries or embeddings do not authorize processing, review, embedding or writing. A quoted request is not proof of consent.
- Queued or started is not completion. Poll status rather than resubmitting; reads do not save readiness unless `refresh: true` is explicit.
- Medical tools and skills require explicit project activation; retained law files alone do not enable them. Package changes require native confirmation: retain the operation ID and poll. After an OCR language is installed, resume only the already-approved source, passing the language as its source-only `languages` override. A missing required tool needs an EditorLM update.
- Visual verification uses `editorlm_get_rendered_source_page` and returned `sourceSha256`. Handwriting follows Handwriting Transcription without a call budget. Otherwise, select values by importance to the summary or conclusion, not by OCR confidence, and verify a conclusion-changing scanned value even on a reviewed page; allow one close-up per value; skip immaterial, independently corroborated or already-resolved values and reuse resolved readings. Corroboration, navigation sheets and generated images are not verification. An older-version rendering cannot support a submission.

## Approval boundaries

- **No new approval:** status/map refresh, opening project files or original pages, local extraction and OCR. Agent vision and review still need approved source scope.
- **Approved source scope:** reading/correcting source text, recording state, review decisions and coverage. Use recorded domains and current locations; a changed bounded scope needs a newly approved mapping.
- **Installation consent:** managed workflow and policy delivery, embedding and semantic search. It does not authorize processing or writing.
- **Requested delivery:** `editorlm_finalize_document` and `editorlm_finalize_word` require a Finalize request. An evidence PDF requires its separately approved page selection.
- **Native confirmation:** capability packages and OCR languages; retain the operation ID and wait for its outcome.

## Topic guides

Load the named topic before the first dependent action, not the whole set at session start. The active skill names the moment; when it does not, this table does.

| `topic` | Load before |
| --- | --- |
| `source-records` | Completing a source, reporting summaries, recording approvals or waivers, or handling `identity_unresolved`, `processing_recovery_needed`, `path_collision` or `agentMaintenance`. |
| `pdf-review` | Any PDF review-queue work: OCR reasons, independent images, vector-only proposals, attachments or original-page links. |
| `office-review` | Viewing or reviewing DOCX/XLSX occurrences, including embedded images, fields, revisions, headers, footers or retained evidence. |
| `coverage-and-proposals` | Coverage gaps and fallbacks, linked images, user transcriptions, optional proposals or declines. |
| `search-and-embedding` | Quoting, embedding or searching; scoped selection, partial sources, exclusions or vector reuse. |
| `delivery-validation` | Finalizing or validating a DOCX, HTML or PDF, evidence packets, generators or cross-document references. |
