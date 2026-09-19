# Corpus map and registry updates

## Navigation

- Read `.editorlm/knowledge/corpus/CORPUS_MAP.md` to select sources.
- It lists registered originals, descriptions, status and available product links; a row is not proof of completion. Routine registration checks size/time. Use `editorlm_get_source_processing_status` for state and `version`: readiness checks may inspect current source/artifact bytes, but do not save by default. Pass `source` for a specific current content version (`sourceSha256`, `canonicalTextSha256`, null before canonical text). Use `detail: "record"` with one source for computed record details, or `refresh: true` to persist readiness changes. Updates, processing and retrieval still verify content hashes.
- Do not edit generated Markdown or the registry. Use the update tool; it refreshes the map automatically.
- `Duplicate of:` identifies identical original bytes by a valid registered source hash that does not conflict with a recorded processed-source hash, even before successful conversion. Its code span contains the exact NFC representative path; it does not merge evidence or waive classification of each approved copy.

## Tool fields

- Summary requirements follow the policy below; a waived summary is not missing evidence. The map shows registry state only. Check `editorlm_project_status` and the tool guide for available retrieval routes.

- After a correction, recheck affected content and references; edit only what changed and re-report the same file with the new version. Refresh the primary summary before later contexts.

- Follow a returned `nextAction` when present. These states currently have no `nextAction`:
  - `registered`: continue from the existing canonical content to the required description and summary.
  - `automatic_processing_pending`: wait for automatic registration and check once more without starting extraction or OCR. If the state is unchanged, report it to the user instead of polling indefinitely.
  - `unsupported` or coverage `partial`: inspect the reported gap using a suitable tool already available to the agent, within the approved local scope. An opaque registration is not format support. Submit checked content and coverage through `editorlm_submit_source_coverage`; use the Convertible Sources fallback procedure. If no suitable tool is available, preserve progress and request one specific conversion or missing input.
  - `incorrectly_placed`: ask the user to move the file to an ordinary source folder before including it.
- A whole-corpus incomplete count does not block an explicitly selected scope with current usable canonical text and valid locations, including OCR before review. Missing summaries or pending visual obligations do not make that text ineligible for embedding. Select exact paths; do not expand the scope automatically.

For later writing and verification, follow Valid portions of sources in the workflow. Current processed passages with valid locations can be used while another portion remains incomplete; text availability and embedding do not establish source completion or verification.

## Update one source

- Context-summary IDs are ASCII: `[a-z0-9][a-z0-9-]{0,63}`. Both writers therefore sort these IDs identically; source paths use NFC Unicode code-point ordering.

1. Retain the `version` returned for the source you read; do not invent hashes.
2. Call `editorlm_update_source_record` with exact `source`, `version`, and only changed `fields`.
3. Summary and navigation fields: `description`, `generalSummaryPath`, `context`, `complete`, `summaryComplete`, `summaryRequirement`; report a later `contextSummary` or an explicit `approval` separately.
4. Set complete only after canonical readiness and the applicable summary policy are satisfied. A required combined summary must cover the full text.
5. For a finished combined summary of the available canonical text while mandatory review remains pending, report `summaryComplete: true` with its path, description and context. This validates the current version, file and references independently; it does not close review obligations or claim the whole source complete. Keep affected conclusions qualified. Report `summaryComplete: false` when withdrawing that summary completion. A full `complete: true` report also publishes summary completion.
6. Record an already-granted explicit user request separately with `approval: {id, domains, scope, contexts, maintainOnUpdate, requestQuote}`. Use an immutable request ID, the exact quote and the actual authorized domains. `scope` is `{kind: "whole_source"}` or `{kind: "source_locations", versionId, locations}`; retain each bounded scope separately. `contexts` contains existing context-summary IDs; an empty list covers the combined summary only. Set ongoing maintenance only as authorized by the approved workflow/request. For an approved mapping after a content change, include `replacesApprovalIds` naming only the active earlier-version bounded approvals being replaced. Retain their domains and contexts; the new exact request quote authorizes the new locations. The tool keeps historical approvals and replaces only their maintenance references. The tool stamps source identity and time. An approval report is not independent proof of consent and does not execute work. Never infer consent from a summary, completion status or note; never ask again just to record an already-approved action.
7. The record detail returns `approvals` and derived `maintenanceScopes`. An older bounded scope marked `requiresScopeMapping` needs an exact newly approved mapping before use with changed content; never apply old page numbers automatically. Whole-source maintenance remains whole-source; one-time approvals do not authorize maintenance. Reuse an approval ID only for an identical retry.
8. Technical paths, OCR state, hashes and other registry fields cannot be set by the agent.

Example fields for a required summary (pass the source's returned version separately):

```json
{
  "description": "The hearing transcript records witness accounts and disputed dates.",
  "generalSummaryPath": ".editorlm/knowledge/documents/<slug>--<12hex>/GENERAL_SUMMARY.md",
  "context": "Current agreed Project Subject",
  "complete": true
}
```

- For required summaries, one finished combined summary is sufficient for primary completion; the following summary rules do not apply to a waived source.
- A uniquely identified rename or restore preserves the registered summary folder; do not rename summary files or reconstruct their path from the new source filename. If status reports `identity_unresolved`, use `identityInquiry` to present candidates and obtain an explicit identity decision before processing or inheriting permissions. Report only `identityResolution: {inquiryRevision, selectedSourceId, requestQuote}` through the update tool, omitting `version`; a null selected ID creates a separate source without inherited permissions. Reload a stale inquiry. All ordinary updates retain the complete version requirement.
- Use the exact `summaryPaths.combined` returned by the record tool; no summaries under `work/` and no shared files across sources.
- Completion requires a description, context (`general` without a subject), at least one bounded `[L1]`/`[L1-L2]` reference and no progress marker. The tool checks syntax and bounds; the agent checks coverage and meaning.
- Missing processing artifacts after a move do not erase the source identity. Follow `processing_recovery_needed` and the returned extraction/OCR action; preserve remaining products, and recheck the canonical text and completion domains after recovery. A missing review queue alone does not make valid text unusable.
- A stale version requires rechecking affected material, not fetching a fresh key and resubmitting old findings.
- Report summary edits again through the update tool. Readiness checks invalidate a changed product's completion report and regenerate its map row as `stale`; the map alone is not a live content check.

## Resume a summary

- Register the summary path with the first `complete: false` report before checking references, so the checker knows its source and version.
- Report `complete: false`; end the file with one `<!-- editorlm-summary-progress: L245 -->` for the last continuously read and summarized line (`L0` initially), not the highest citation.
- Check `version` and do not skip missing or unclear progress. The summary is the progress record; do not add a JSON coverage field.
- Before completion, check coverage and any pending context review, then remove the marker. Apply these rules to later context summaries too.
- If context changes mid-summary, record the pending context review in the partial summary and revisit earlier units before completion; update the description and registered contexts too.

## Additional approved context

- A waived source cannot receive a context summary. An explicit request for a summary revokes its waiver via `user_decision: required`; finish and register the combined summary first, then follow the normal later-context rules.

- Get required source-specific paths from `editorlm_get_source_processing_status` with `source` and `detail: "record"`; read `sources[0].summaryPaths`.
- Only after initial processing is complete and a new context is approved, choose a lowercase ID (letters, digits, hyphens; at most 64 characters). Use `contexts/<id>.md`; check for an existing file before creating it.
- Preserve earlier summaries. A registered ID keeps its topic and path; resubmit the identical context text for the same ID.
- Report separately: `fields: {"contextSummary": {"id": "appeal", "path": "<source-summary-directory>/contexts/appeal.md", "context": "Approved appeal question", "complete": false}}` with the read `version`.
- Report `complete: true` inside `contextSummary` after finishing that summary. Optional context work does not control primary embedding readiness.
- Each additional context retains its own version and completion.

## Summary policy

- Read `navigation.summaryRequirement` from the source record. Absent or outdated policy means `required`. An explicit user decision follows the registered source identity across content updates, renames and identity-preserving restoration until the user changes it; do not request the same waiver again. Content-based agent and managed defaults remain bound to `sourceSha256` and require current classification after content changes. A different source identity never inherits the old decision merely because its path or name matches.
- Only the text of laws and regulations, including their schedules, receives the default waiver. Judgments, opinions, contracts, pleadings, commentary, mixed collections and orders as a separate category do not. A filename is not classification evidence.
- Within approved processing, after conversion, read the first at most 200 canonical lines and search headings/provisions with bounded output. Record the read version and supporting `[L1-L20]` ranges. If classification is unclear, retain `required`; do not read the entire source just to classify it.
- Report `summaryRequirement` with `status: "waived"`, `decidedBy: "agent"`, `reason: "law_default"`, concise `explanation`, and `classification: {version, lineRanges}`. Submit it together with `description` and `complete: true` once canonical readiness is satisfied; no second call is required. Omit `sourceSha256` and `decidedAt` from the policy input: the update tool stamps them from the verified request `version` and its clock.
- For an explicit user instruction, report `decidedBy: "user"`, `reason: "user_decision"`, requested `status: "required" | "waived"`, explanation and exact `userRequestQuote`; omit `classification`. The tool supplies the policy hash and timestamp. This is agent-reported consent, not independently verified conversation evidence. Never invent a user request.
- A current user decision overrides defaults; the verified managed default overrides agent classification. Never report the internal `editorlm` origin. Registration grants `managed_source` only for bytes matching the enabled capability's signed release. Without activation, use ordinary content classification. An already recorded managed waiver survives capability removal while source bytes remain unchanged.
- For waived sources, report a concise description, current version and completion; omit summary paths, `context`, summary kind and hashes. For a managed source, a scoped processing-status check reconciles readiness after conversion. Missing or stale canonical text, locations, OCR review or unresolved pages still block completion.
- Create no summary notice, reference-guide file or context summary. Existing summaries are preserved as `navigation.retiredSummaries`, not active evidence navigation; never edit that metadata. A requested summary first changes policy to `required`; validate and re-report preserved work before using it as current.
- Navigate a waived source through the map, bounded canonical search and available tools/embeddings; verify claims and exact wording against the original. Neither the description nor the waiver asserts legal currency. Subject changes alone create no summary obligation.


An already registered context summary can be refreshed against current usable canonical text while other source obligations remain open. This does not authorize a new context or certify source completion. A maintenance task's `contextIds` identifies approved context summaries still needing work even when the combined summary is current; retain the original context topic/path and report its current version after updating.
