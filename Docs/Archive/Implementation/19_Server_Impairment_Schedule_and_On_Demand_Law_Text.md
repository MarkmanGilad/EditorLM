> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 19 — Server Impairment Schedule and On-Demand Local Law Text

**Status:** **Delivered in the 1.3.1 codebase and deployed.** The managed service is live and reports dataset version 1.0.0. Installed authenticated parity, privacy, latency, migration, rollback, and failure-mode evaluation remain release gates, tracked in [Release Readiness](../Operations/Release_Readiness.md). Stage 16 is the archived local baseline.

## Implementation outcome

Version 1.3.1 moves the five original schedule JSON files and the generated locator JSON under the server-only Python service tree, removes the local TypeScript search implementation and runtime/project JSON copies, and keeps only `DisabilityStatue.html` plus `SOURCE_VERSION` on the desktop. Redundant PDF, DOCX, and DOC copies are removed during project upgrades. The existing MCP tool now bridges authenticated schedule requests to the managed service and supports `structured`, `source`, and `both`; source text is extracted locally only for a single requested `provision_id`. All 353 provision IDs have digest-checked HTML ranges, and sampled cross-chapter tests compare structured titles and percentages with the extracted HTML. The code is not operational for users until the managed service is deployed and `editorlm.skillServiceUrl` is configured.

## Purpose

Protect EditorLM's structured impairment-schedule data and navigation logic by moving all managed schedule JSON and deterministic search to the authenticated EditorLM service. Keep the retained law source on the user's computer. Reading the original provision is optional and happens only when Codex requests it, either on its own initiative or because the user asks for the exact or complete wording.

This is a friction and product-asset protection measure, not absolute secrecy. A determined user who possesses the original law can recreate a structured representation, and any provision returned by the service can be retained by the user.

## Current behavior

The local `search_impairment_schedule` tool currently loads all five managed JSON files on every call:

| File | Current role |
| --- | --- |
| `editorlm_manifest.json` | Scope, currency warning, permitted use, and source-file provenance. |
| `chapter_description.json` | Chapter-level routing for broad search terms. |
| `statute_no_disability.json` | Reduced navigation tree searched for diagnoses, functions, symptoms, and findings. |
| `para_ids.json` | Stable provision IDs used to resolve a navigation match to a complete provision. |
| `statute_dict.json` | Structured provision conditions, percentages, titles, and paths returned to Codex. |

The historical HTML, PDF, and Word copies were not read by the local lookup tool. Stage 19 retains only the HTML because it is the source used for bounded original-law extraction; the PDF and Word copies provided no runtime function.

## Approved storage boundary

### Server-only

- All five existing JSON files.
- The deterministic normalized search implementation.
- A generated provision-to-source locator index.
- Dataset release metadata and immutable version history.
- Compatibility rules between client versions, structured dataset versions, and local source versions.

These assets remain standalone Python-service files or data files. Do not embed them as TypeScript strings, package them in the VSIX, copy them into projects, or provide a complete local fallback.

### Local desktop

- `DisabilityStatue.html` as the machine-readable retained source used for an optional provision-text request.
- A minimal non-JSON version marker and integrity digest sufficient to select and validate the matching server release.

No structured schedule JSON remains in the extension runtime or initialized project after migration. The source files remain managed, hidden by the normal clean Explorer view, and protected against accidental editing or deletion by the existing VS Code read-only rules.

## Stable MCP contract

Keep the existing tool name `search_impairment_schedule` so native skill activation and agent behavior remain familiar. Preserve the existing `query`, `chapter`, `provision_id`, and `limit` inputs and add:

```text
view: "structured" | "source" | "both"
```

`view` defaults to `structured`.

### `structured`

- A text query searches the server dataset and returns bounded candidate provisions.
- A `provision_id` request returns the complete structured provision, conditions, percentages, path, provenance, scope, and currency warning.
- This preserves the present workflow and does not read the local HTML.

### `source`

- Requires one exact `provision_id`; it is not allowed for a broad or multi-result query.
- The authenticated server returns only the release metadata and source locator needed for that provision.
- The local MCP runtime validates the local HTML version and digest, extracts the complete bounded provision, converts its HTML fragment to faithful readable text, and returns that text with its source locator.
- It does not include the structured interpretation unless required metadata happens to overlap.

### `both`

- Requires one exact `provision_id`.
- Returns the structured server result and the locally extracted source text as separately labelled fields.
- It must never merge the two wordings or present the processed wording as a quotation from the source.

The result schema distinguishes at least:

```text
structured_interpretation
source_text
source_locator
provision_id
dataset_version
source_version
source_sha256
currency_warning
```

Fields that do not apply to the selected `view` are omitted rather than filled with misleading empty values.

## Source locator and extraction design

The Word-generated saved HTML is large and is not suitable for unbounded agent reading. Build a release-time locator index that maps every retrievable `provision_id` to an exact start boundary, end boundary, source version, whole-file SHA-256 digest, and extracted-text digest.

The locator index remains server-only. On a `source` or `both` request, the server returns only the locator for the requested provision. The local runtime:

1. verifies that the installed HTML has the expected version and whole-file digest;
2. reads only the bounded fragment identified by the locator;
3. removes markup while preserving headings, paragraphs, lists, tables, notes, and legally meaningful ordering;
4. normalizes presentation whitespace without paraphrasing or rewriting words;
5. verifies the extracted-text digest; and
6. returns the readable source text and a precise local locator.

If any version, boundary, or digest check fails, the tool returns a specific incompatibility error. It must not silently search for similar wording, substitute the structured JSON text, read the entire law into the agent context, or claim that an approximate match is the requested original provision.

## Agent behavior

Update the complete server skill bodies without changing the impairment-first workflow:

- Use `view: structured` for normal discovery, classification, condition comparison, and candidate selection.
- Do not automatically read original-law text for every candidate.
- Codex may request `view: source` or `view: both` when the user requests the complete or exact provision, when Codex needs the original wording, or when a material distinction cannot responsibly be resolved from the structured representation.
- Quote legal wording only from `source_text`, never from `structured_interpretation`.
- Preserve the currency warning. The retained source is not described as current law until the separate legal-currency review is complete.

This remains an optional agent tool action. It is not an automatic verification gate and does not add a separate user approval requirement for reading the packaged local law.

## Authenticated server flow

1. The local MCP receives the unchanged tool call and resolves the initialized project and installed account.
2. The extension bridge authenticates the request with the existing EditorLM session and entitlement boundary.
3. For a query or structured provision request, the Python service searches or retrieves the server-only dataset.
4. For `source` or `both`, the service returns the single provision's signed/versioned locator; the local MCP extracts the source fragment from the installed HTML.
5. The MCP returns one normal structured tool result to Codex.

The service must use HTTPS, bounded inputs and outputs, entitlement checks, request IDs, rate limits, safe errors, and `Cache-Control: no-store`. Search text can reveal medical information, so skills and tool descriptions must instruct Codex to send only the minimum diagnosis, function, symptom, or finding needed for lookup—never a person's name, identifier, complete medical narrative, or source document. Production logs must not retain raw search queries or returned provision text.

## Implementation changes

### Python service

- Add versioned schedule release loading and schema validation.
- Port the current deterministic normalization, chapter routing, ID resolution, result bounding, and complete-provision retrieval without changing search semantics.
- Add authenticated search and provision endpoints behind the same account-entitlement policy used for protected skills.
- Generate and validate the provision locator index from the exact release HTML.
- Return only the requested bounded result or locator; never expose bulk dataset download endpoints.

### TypeScript client, bridge, and MCP

- Add the `view` field to the existing MCP schema with `structured` as the default.
- Replace local JSON loading with the authenticated bridge request.
- Add bounded local HTML extraction for `source` and `both` responses.
- Remove runtime installation of schedule JSON and stop copying JSON into initialized projects.
- Keep local source files and their read-only protection.
- Do not include server data, search implementation, locator indexes, or hidden local fallbacks in compiled TypeScript.

### Project migration

- On initialization and upgrade, install or refresh the approved local source version and its non-JSON version/digest marker.
- Remove only EditorLM-managed copies of the five schedule JSON files after the matching server release and local source version are available.
- Preserve user files and unrelated `.editorlm` state.
- Make migration idempotent and recoverable. An interrupted upgrade must leave either the old complete local implementation or the new complete server/local-source pairing, never a mixed unusable state.

## Verification

### Search parity

- Run the current local implementation and the server implementation against the same fixed query corpus.
- Require identical normalization behavior, chapter routing, provision IDs, result ordering, limits, no-match behavior, complete conditions, percentages, provenance, scope, and currency warning.
- Cover Hebrew, English, mixed-language, punctuation, niqqud, broad chapter terms, exact provision IDs, and invalid inputs.

### Source extraction

- Prove that `structured` never opens the local HTML.
- Prove that `source` and `both` require exactly one valid `provision_id`.
- Validate every provision locator against the release HTML, including the first and last provision in each chapter, nested conditions, tables, notes, and adjacent provisions with similar headings.
- Compare extracted text with rendered HTML/PDF samples and ensure that no text from the next provision leaks into the result.
- Verify digest mismatch, missing source, incompatible version, malformed HTML, and truncated-file errors.

### Protection and privacy

- Inspect the VSIX, installed MCP runtime, initialized projects, source maps, logs, and error messages to confirm that none contains the schedule JSON, bulk locator index, or server search implementation.
- Confirm that direct and repeated provision requests remain bounded and rate-limited. This is deterrence, not a claim that individually returned provisions cannot be accumulated.
- Confirm that server and client logs exclude medical queries, returned provision text, account tokens, local paths, and document content.

### Agent behavior and performance

- Compare full local and migrated sessions for classification accuracy, provision selection, tool-call count, latency, and token usage.
- Confirm that ordinary classification stays on `structured`, while an explicit request for exact wording causes a deliberate `source` or `both` call.
- Confirm that Codex never labels processed JSON wording as the original law and never claims legal currency without review.
- Test network loss and service errors with truthful, actionable messages and no silent local-data fallback.

## Acceptance criteria

1. No managed impairment-schedule JSON is packaged in the VSIX, installed runtime, or initialized project.
2. All five JSON roles remain represented in the server implementation and search parity passes.
3. Existing structured searches behave the same through the unchanged MCP tool name.
4. Original-law text is read only after an explicit `source` or `both` tool call for one `provision_id`.
5. The returned original wording is extracted locally from the exact compatible HTML and is clearly separated from structured data.
6. The normal structured path incurs no local HTML read and no automatic legal-text verification.
7. Server requests contain no project source files or patient identifiers, and raw medical queries are not retained in logs.
8. Installed upgrade, clean-install, rollback, offline-error, and disclosure-resistance evaluations pass before release.

## Release order

1. Freeze one paired structured-data and source-HTML release.
2. Generate and validate the complete server-only locator index.
3. Deploy the authenticated schedule service while leaving the current local client unchanged.
4. Release the compatible client with the new MCP contract and local extractor.
5. Migrate managed project/runtime copies only after the service and paired source release pass health checks.
6. Run installed Codex parity, privacy, source-extraction, and failure-mode evaluations.
7. Remove the old local JSON packaging path only after rollback has been proven.

Related design plan: [Summary Waiver Policy](../Document_plan/implementation/10_Summary_Waiver_Policy.md). Planned changes are tracked there separately from this delivered-stage record.
