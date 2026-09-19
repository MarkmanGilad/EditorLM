> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 8 — Embeddings and Semantic Retrieval

**Status:** **Finished.** The local embedding/retrieval implementation, deployed Supabase gateway, shared consent, allowance warnings, recovery behavior, and universal typed page-aware indexing are implemented and verified. Remaining release evaluation is tracked in [Release Readiness](../Operations/Release_Readiness.md); post-beta payment work is in the [Accounts and Billing roadmap](../Accounts_and_Billing/01_Overview.md).

## Goal

**Plan 14 update — 2026-09-19, local only:** Current canonical text with valid locations is eligible in an explicit source scope before review or summary completion. Index schema 6 durably checkpoints exact text/model vectors separately from source occurrences. Metadata and original-version changes reuse identical vector input; text edits recompute affected chunks and overlaps. Final publication checks current sources/locations under the registry lock, and a late provider response cannot overwrite a newer committed index. No migrations or deployment are included. Plan 14 remains open for its shared registry contract, image work and integrated host acceptance; this update does not close that plan.

Give Codex an EditorLM-owned, narrowly scoped tool interface for automatic incremental source embedding and local semantic retrieval. Before installation or first use, the user acknowledges separately that Codex uses the user's ChatGPT account and that embedding/search consume EditorLM tokens under the user's EditorLM plan. After both acknowledgements, Codex embeds completed source scopes and issues semantic queries without further approval prompts.

The acknowledgement is awareness of the two usage channels, not authorization for a future token purchase. Any later purchase or top-up requires its own explicit transaction confirmation. Source Processing still requires approval before source content is read; only EditorLM embedding and semantic-query calls use the standing installation consent.

The EditorLM panel does not gain embedding, retrieval, processing, or workflow buttons. After initialization it continues to show account/file-registration information and the direction **Ask the agent how to continue**. Codex guides the workflow through the managed skills and tools.

## Implemented local slice

- `src/embedding/` owns source validation, SHA-256 fingerprints, deterministic paragraph/line-aware chunking, the `.editorlm/index.sqlite` schema, vector serialization, durable per-batch checkpoints, incremental reuse, quote/job persistence, query caching, and exact cosine ranking.
- `src/mcp/server.ts` exposes only `editorlm_project_status`, `editorlm_quote_embedding`, `editorlm_embed_sources`, `editorlm_embedding_status`, and `semantic_search_sources` over stdio. Project status reports registered, corpus-mapped, canonically complete, embeddable, and indexed state separately.
- `src/integrations/editorLmBridge.ts` keeps the EditorLM session inside the extension and gives every active VS Code window its own authenticated named-pipe descriptor. The MCP client selects a live descriptor by workspace and falls back past stale windows, so closing an installer/bootstrap or unrelated project window cannot remove another project's bridge. Ephemeral bridge secrets remain in extension global storage, never in a project or Codex configuration.
- `src/integrations/codexMcpRegistration.ts` applies the installation consent by installing the packaged runtime into stable extension global storage and adding EditorLM's personal Codex MCP section. Registration is reconciled on every activation so upgrades replace the former single-descriptor path automatically. The same section marks all five narrowly scoped tools as approved, preventing later per-call Codex permission cards. **EditorLM: Enable Tools in Codex** remains a recovery command and **EditorLM: Remove Tools from Codex** removes only EditorLM's section. The Node-only `vscode:uninstall` hook performs the same scoped cleanup when VS Code completes extension removal.
- The panel remains initialization/status only. Tool registration is extension lifecycle work rather than a workflow button or a normal user-directed step.

## Approved architectural direction

Use a minimal local MCP integration rather than accumulating shell commands with custom output conventions. One embedding command would be slightly quicker to prototype as a CLI, but Stage 8 needs several related, repeated, structured interactions: project status, an embedding quote, embedding execution, embedding status, and semantic search. MCP gives Codex typed arguments and results and creates one stable interface for those operations.

The MCP implementation is EditorLM product code, not a user-project artifact and not executable logic embedded in a skill. Its implemented structure is:

```text
src/
  mcp/
    server.ts
    bridgeClient.ts
  embedding/
    chunker.ts
    embeddingService.ts
    indexStore.ts
    projectCorpus.ts
    fingerprints.ts
    models.ts
    semanticRanker.ts
```

The MCP layer validates and routes tool calls. Deterministic embedding/index behavior belongs under `src/embedding/` so it remains independently testable and is not coupled to the transport. The compiled MCP runtime is packaged with EditorLM's VSIX and updated with the extension. It is not copied into every initialized project.

[OpenAI's tool documentation](https://developers.openai.com/api/reference/cli/resources/responses/methods/create) describes MCP and custom tools as supported ways for a model to call application code. The installation/first-run screen explicitly states that accepting the two usage conditions also registers and approves EditorLM's five local Codex tools. That single consent gate authorizes the scoped configuration change; EditorLM does not add broader permissions or credentials.

The local architecture proof passes: the installed Codex configuration uses stdio `mcp_servers`, the packaged Node runtime supports `node:sqlite`, the EditorLM server completes MCP initialization and lists only the narrow tool surface, configuration edits are round-trip tested, and the named-pipe bridge validates the active workspace without exposing SecretStorage. Direct invocation of the Windows Store `codex.exe` is blocked in this development sandbox, so actual Codex discovery/calling after explicit registration remains a packaged acceptance test rather than a claimed result.

## Skill and tool responsibilities

The managed embedding skill determines the workflow:

1. Confirm that the selected sources have complete Source Processing artifacts.
2. Call `editorlm_project_status` and select only newly completed or stale sources.
3. Create the local quote internally and execute it immediately with exact source paths. Do not request embedding approval.
4. Use semantic search when useful without a timed authorization prompt.
5. Report only blocking failures. The extension warns at 75% usage and exhaustion; ordinary successful embedding remains silent.

The skill does not implement chunking, gateway requests, vectors, SQLite writes, retries, or ranking. A skill can tell Codex when and how to call a tool; it does not itself create a native callable capability.

The MCP tools and underlying EditorLM services own:

- validation that paths belong to the active initialized project and processed corpus;
- validation that sources are registered and have the required processing artifacts;
- deterministic chunking and source-location mapping;
- source and chunk fingerprints;
- unchanged-content reuse and changed-content invalidation;
- authenticated EditorLM gateway requests;
- quote, allowance, reservation, usage, and settlement handling;
- retries and idempotency;
- local SQLite schema and vector writes;
- exact local vector ranking and structured result validation.

Codex passes source identifiers or relative paths from the completed processing scope. It must not create vectors, manipulate `.editorlm/index.sqlite` directly, provide provider credentials, or construct arbitrary gateway requests.

## Initial tool surface

Start with the smallest read-only proof and add tools incrementally:

```text
editorlm_project_status()
editorlm_quote_embedding(sources)
editorlm_embed_sources(quote_id)
editorlm_embedding_status(sources?)
semantic_search_sources(query, scope?, limit?)
```

`editorlm_project_status` refreshes the account snapshot and returns structured workspace state. `registeredSources` is the local registry count; `corpusMappedSources` counts registered paths represented in `CORPUS_MAP.md`; and `sourceProcessingComplete` is true only when every registered source is currently complete under its registered summary policy and there are no path collisions. `processedSources` and `embeddableSources` count the same current complete-source set and may be non-zero while the whole corpus remains incomplete. Markdown completion markers are not authoritative. Index counts remain under `embedding`.

`editorlm_quote_embedding` remains a local, read-only internal safety operation. It computes deterministic chunk/token bounds from a fresh account snapshot, makes no provider call, and sends no source text externally. Quote IDs, fingerprints, estimates, model/pricing metadata, and expiry remain internal. Expiry or a changed source version causes an internal status/quote refresh rather than a user approval prompt.

`editorlm_embed_sources` accepts a valid internal quote ID rather than arbitrary chunks. It revalidates source scope and versions, reserves allowance, embeds only changed chunks, stores vectors locally, settles actual usage, and releases unused reservations.

`editorlm_embedding_status` reports local index readiness, stale sources, model identity, and account allowance without reading source content.

`semantic_search_sources` accepts a query, optional source scope, and result limit. It returns a short ranked set of normalized excerpts and precise source pointers. It does not provide a general file-reading, listing, summary, or project-context API. Codex opens and verifies the indicated local source or knowledge artifact with its normal tools.

## Credential and process boundary

The existing EditorLM account credential remains in VS Code SecretStorage. It must not be copied into `.editorlm/`, Codex configuration, an MCP argument, a generated skill, logs, or environment variables exposed to project commands.

A separately launched process cannot assume access to VS Code SecretStorage. The local MCP integration must therefore either run within the trusted EditorLM extension boundary or use a thin, authenticated local bridge back to the running extension. The extension remains responsible for the existing `EditorLmEmbeddingGatewayClient` and authenticated provider requests. The MCP proof must select and test the smallest Codex-supported transport that preserves this boundary.

The intended call path is:

```text
Codex
  -> local EditorLM MCP tool
  -> trusted EditorLM extension/service boundary
  -> authenticated EditorLM gateway
  -> embedding provider
  -> vectors returned to the extension
  -> local .editorlm/index.sqlite
```

No provider key or project file is hosted by the MCP server. Under the installation consent, the gateway receives only normalized chunk batches for completed sources and focused semantic-query text. Vectors, source paths, summaries, drafts, index records, and complete project files remain local.

## Installation consent boundary

Installation has one consent gate with two checked acknowledgements: Codex uses the user's ChatGPT account under that account's plan and limits; and embedding plus semantic search consume EditorLM tokens, with any applicable token charge governed by the user's EditorLM plan. The same screen states that continuing registers and approves EditorLM's five local Codex tools so they can run without repeated permission prompts. Installation cannot continue until both boxes are checked. A VSIX-only installation presents the same gate before account registration or project setup and writes the same user-level consent record.

The bridge rejects embedding calls when that record is absent or invalid. Once it exists, no source-scope, quote, query, restart, or time-based approval prompt is used. This standing consent does not authorize a future token purchase; purchase UI must obtain a separate transaction confirmation.

Local SQLite ranking has no time limit and creates no provider charge. Each new semantic query still requires a small query embedding through the gateway before local ranking, so it remains subject to the account allowance; identical normalized queries reuse the bounded local cache. The user is notified only when semantic search cannot proceed, especially when the allowance is exhausted. Exact or keyword workspace search remains available locally.

### Normal user-facing flow

Successful automatic embedding needs no chat message. At 75% usage, show one short warning. At exhaustion, state that smart search is paused. Do not show quotes, chunk counts, token forecasts, models, pricing metadata, or expiry details.

## Charging and allowance design

Because the EditorLM gateway uses EditorLM's server-side provider credential, the provider charges EditorLM. The gateway—not Codex, the skill, MCP client, or extension estimate—is authoritative for account entitlements and billable usage.

For the beta, use an included or manually assigned monthly embedding-token allowance with a hard limit. Do not collect payments or permit negative balances in Stage 8. Measure real corpus and query usage before setting subscription prices, prepaid-credit packages, or margins.

Use this billing sequence:

```text
installation or first-run consent
  -> internal status and quote
  -> reserve estimated allowance
  -> embed approved batches
  -> settle successful actual usage
  -> release unused reservation
  -> semantic search remains available without timed authorization
```

The internal quote uses a cached snapshot of the gateway's current allowance and configuration; the gateway remains authoritative. Provider prices, model names, token forecasts, and monetary estimates are not shown as price promises. Work proceeds automatically while allowance remains. The extension warns once at 75% and at exhaustion. Any purchase or top-up requires separate transaction confirmation even though the user acknowledged at installation that EditorLM tokens may carry a cost.

Each server-side usage record must include only the minimum billing and operational metadata:

- EditorLM account ID;
- quote/job ID and idempotency key;
- model and pricing version;
- reserved, successful, settled, and released token counts or credits;
- provider cost and EditorLM credits charged;
- timestamps and terminal status.

It must not include source text, source paths, source identifiers, project names, summaries, vectors, queries, or Codex conversation data.

Retries must not create duplicate user charges. Successful batches are settled once, and failed or unaccepted batches release their reservation. Stage 7 now provides a conservative UTF-8 reservation bound with bounded per-chunk padding, an actual-usage settlement cap, safe released-request re-reservation, and rejection of in-flight or completed duplicates before provider use. Its forward migration and matching Edge Function revision must be deployed and reverified together before Stage 8 sends real source chunks.

OpenAI documents client request IDs for tracing but does not document replayable embedding responses. EditorLM therefore implements one bounded recovery for a completed request whose vectors were not received locally. The original stable request ID is retried first; a `request_already_completed` result permits one linked recovery request UUID. The recovery stores no source metadata or vectors server-side, does not reserve or settle against the user's allowance, and is limited by a unique account/original-request constraint. If that single recovery response is also lost, the job stops for manual support rather than opening unbounded provider calls.

Cost controls include:

- embed only the smallest approved processed-source scope;
- skip unchanged source and chunk fingerprints;
- re-embed only changed chunks;
- never re-embed merely because `work/PROJECT_SUBJECT.md` changed;
- cap tokens per job, account, and time period at the gateway;
- use bounded chunk overlap;
- store and reuse vectors locally;
- cache identical normalized query embeddings locally when appropriate;
- stop before provider submission when the allowance is insufficient.

## Local processing and index design

An embeddable source must have current registered metadata, non-empty canonical readable text, applicable versioned source locations, a current description, no unresolved processing gaps, and completion under its registered summary policy. A required-summary source needs one current combined `GENERAL_SUMMARY.md` with valid bounded canonical references and no progress marker; a valid law/regulation waiver omits only that summary requirement. Directly readable document, code and configuration files use their original line ranges. Long sources remain one canonical source and one combined summary; chunks retain the original source version and precise location. Project status and quote creation use the same readiness validator, so `processedSources` and `embeddableSources` reject whitespace-only canonical text, malformed locations, stale summaries and unresolved review gaps identically.

When `sourceProcessingComplete` is false, quote creation requires an explicit non-empty source-path list. It never silently interprets an omitted scope as all mapped sources or skips an unready source. Codex states only the ready document count relative to the registered corpus when partial coverage matters. Newly completed sources are added automatically through the same internal quote flow. Once corpus-wide completion is true, an omitted internal scope may retain the existing all-mapped-sources behavior.

The local project stores derived retrieval state at:

```text
.editorlm/index.sqlite
```

The EditorLM development repository may be stored in Dropbox, but initialized user projects and their `.editorlm/index.sqlite` files are expected to reside in ordinary local folders rather than synchronized storage.

The SQLite database contains only rebuildable local retrieval data, including source versions, deterministic chunks, source-location metadata, embedding model/vector format, vector BLOBs, local job state, and any bounded query-embedding cache. It is not a project database, file registry replacement, cloud vector store, or second file watcher.

The database and other internal `.editorlm/` files may contain normalized source text. Project initialization and managed upgrades therefore preserve the user's existing root `.gitignore` and add `.editorlm/` exactly once. This prevents ordinary broad Git staging from adding untracked EditorLM internal state; EditorLM does not initialize Git or silently remove already tracked files from a repository.

The concrete SQLite runtime is `node:sqlite`, loaded only by the separate MCP process. This choice adds no npm package, native binary, WASM bundle, or platform-specific VSIX artifact and preserves Stage 1's zero-runtime-dependency packaging model. Because `node:sqlite` requires a sufficiently recent Node.js version, explicit MCP registration probes the selected Codex-bundled or system Node runtime before changing Codex configuration and fails with a clear update requirement when support is absent. The implementation does not add a native SQLite vector extension: it stores vectors as Float32 BLOBs, loads compatible vectors locally, and performs exact cosine ranking. The deterministic chunker targets about 6,000 characters, caps a normal chunk at 8,000 characters, and carries up to 500 characters of whole-unit overlap. A native acceleration layer may be evaluated later only if representative corpora fail the retrieval performance target.

File additions, changes, moves, and deletions continue to come from the existing VS Code watcher and source registry. Stage 8 uses stored source-version fingerprints to mark related chunks and vectors stale; it does not rescan the whole corpus after every file event or introduce another watcher.

Changing the Project Subject creates new context-directed summaries only. It does not rebuild unchanged normalized source text, chunks, or vectors. Deleting `.editorlm/index.sqlite` is safe; an approved rebuild can recreate it from the registered sources and local processing artifacts.

## Semantic retrieval behavior

Semantic search embeds only the query needed for the search, ranks against local vectors, and returns the requested number of compact results. Each result must include:

- source path or stable local source reference;
- source-version fingerprint;
- precise available page, slide, heading, paragraph, cell/range, text range, or visual label;
- bounded normalized excerpt;
- similarity score;
- stale/current status.

Retrieval results are navigation evidence, not verified claims. Codex must open the cited local artifact or original source and verify the relevant material before relying on it in writing.

Keyword search remains a normal Codex/workspace operation for names, quotations, citations, and exact wording. EditorLM does not build a competing keyword-search interface.

## Implementation sequence

1. **Implemented locally:** stdio MCP transport, extension-initiated MCP registration, explicit recovery/removal, uninstall cleanup, active-workspace validation, read-only project status, and the secure extension bridge.
2. **Implemented locally:** deterministic chunking, source fingerprints, SQLite schema, Float32 serialization, and exact ranker.
3. **Implemented locally:** versioned account snapshots, internal local quotes, stable request IDs, incremental reuse, one EditorLM-funded recovery, status-only per-source readiness caching, search, and query caching without timed query authorization.
4. **Implemented locally:** two required installer/first-run acknowledgements, shared user-level consent enforcement, automatic managed-skill embedding, and 75%/exhaustion warnings.
5. **Verified through the packaged setup:** version `0.0.117` installed successfully into the EditorLM profile, activated the extension and local bridge, registered the MCP tools, and supported the real-project embedding/retrieval and post-deployment smoke tests. The separate VSIX-only fallback remains to be checked.
6. **Verified externally:** the three Stage 7/8 migrations and matching Edge Function were deployed together; the migrated-schema pgTAP suite passed all 23 assertions, post-deployment schema/function checks passed, one consent-gated semantic search returned three current results, and a duplicate-request concurrency test produced exactly one execution with zero stranded reservation.
7. **Implementation finished:** cross-format and release evaluation is recorded in [Release Readiness](../Operations/Release_Readiness.md) rather than maintained in this stage.

## Verified real-project beta evidence

On 2026-08-22, the installed EditorLM profile was exercised in `C:\Users\ASUS\EditorLm - Test`. The local SQLite index records three completed embedding batches covering four processed PDF sources, with 42 chunks and 42 vectors. Before deployment it recorded nine semantic-query requests, and the project work log recorded successful semantic retrieval after the additional sources were processed and embedded.

The VS Code installation log records successful installation of `editorlm.editorlm-0.0.117` into the EditorLM profile before the post-deployment checks. After the production gateway deployment, a tenth unique semantic query returned three current local results. A concurrent duplicate-request test through the installed extension bridge produced one successful provider response and one `request_in_progress` response, settling 10 tokens once. A final status refresh reported an active account, 46,115 used tokens, zero reserved tokens, four indexed sources, and 42 indexed chunks. This closes the packaged-setup, actual Codex discovery, real-corpus retrieval, post-deployment client smoke, and live duplicate-execution acceptance items; it does not replace the separate VSIX-only fallback or broader evaluations.

## Required tests

- Codex discovers and calls the read-only MCP status tool in a packaged extension environment.
- The installation/first-run consent explicitly covers the scoped MCP registration and approval of all five EditorLM tools; no later registration or per-tool confirmation appears, and removal remains available.
- No credential appears in project files, MCP arguments, logs, errors, or generated skills.
- Quote creation is local, uses a cached versioned account snapshot, makes no gateway or provider call, sends no source text externally, and reserves no allowance.
- A missing or stale account snapshot makes the quote tool return `account_snapshot_required`; it never refreshes through the network, and a successful `editorlm_project_status` call allows a later quote retry.
- A partial corpus map reports individually completed, ready sources as embeddable while `sourceProcessingComplete` remains false; a mere path mention does not qualify a source.
- Project status and quote creation apply the same trimmed-text and parsed location-map validation; whitespace-only text or a malformed map cannot be counted as embeddable.
- An incomplete corpus accepts only an explicit quote scope made entirely of individually completed sources; omitted, unmapped, and unprocessed scopes are rejected before any provider call.
- Embedding a completed partial scope, processing more sources, and embedding an expanded scope reuses unchanged vectors and sends only newly ready chunks. Semantic search over the partial index works and is disclosed as partial coverage.
- The Windows installer cannot continue until both usage acknowledgements are checked; VSIX-only first run enforces the same two acknowledgements.
- The bridge blocks embedding when the shared user-level consent record is missing or malformed.
- Completed sources embed automatically with internal status and quote calls; no source, quote, query, restart, or timed approval prompt appears.
- Expired internal quotes and changed source versions are refreshed and revalidated internally.
- Repeated semantic queries do not trigger authorization prompts.
- The normal response omits chunk counts, token forecasts, remaining-after-maximum estimates, model names, pricing versions, quote expiry, and monetary estimates.
- Sufficient allowance produces no prompt; 75% and exhaustion each produce one simple warning without repetition.
- Installation acknowledgement does not authorize a later token purchase; every purchase requires separate transaction confirmation.
- Server-side allowance checks reject over-budget work before provider submission.
- Reservation, settlement, release, partial failure, cancellation, and retry paths are idempotent.
- Every retry of the same logical embedding batch reuses its persisted request ID; concurrent retries produce exactly one executable reservation, and a new request ID is created only for a newly quoted batch or changed chunk/source fingerprint.
- Server-side preflight never under-reserves multilingual input, including representative Hebrew text, and actual settlement cannot silently exceed the account allowance.
- A lost response after provider completion follows the approved bounded recovery policy, produces usable local vectors, and never charges the user's allowance twice.
- Every successful provider batch is transactionally checkpointed with its stable request membership and usage before the next batch begins; interruption and resume do not resubmit an already durable batch or spend the recovery budget on deferred local writes.
- Gateway persistence and logs contain no source text, source path, query text, vector, summary, project name, or Codex data.
- Chunking is deterministic and every chunk maps to an exact available source location.
- Repeating an unchanged embedding job reuses local vectors and creates no provider charge.
- Changing one source invalidates and re-embeds only its changed chunks.
- Changing only the Project Subject creates no new source-vector work.
- SQLite deletion and approved rebuild produce a valid equivalent local index.
- Semantic results point to the correct passages on representative English, Hebrew, legal, academic, PDF, DOCX, PPTX, Markdown, spreadsheet, and long-document sources.
- Exact local ranking meets the defined corpus-size and query-latency target without a native vector extension.
- Packaged VSIX installation, update, reset, and uninstall behavior leave no orphaned running MCP process or invalid registration.
- Project initialization and upgrades preserve existing `.gitignore` content while excluding `.editorlm/` once.

## Acceptance criteria

- Codex controls the embedding/retrieval workflow through the managed skill and narrow EditorLM tools; the panel remains initialization/status only.
- Installation or VSIX first run requires both ChatGPT-account-use and EditorLM-token-cost acknowledgements before setup can continue.
- After that standing consent, every fully processed source may be embedded automatically with a valid internal quote; incomplete-corpus work still uses an exact source list and partial-coverage disclosure.
- Semantic search requires no project-level, query-level, restart, eight-hour, or other periodic authorization.
- The ordinary user flow shows document coverage and useful outcomes, not technical quote, token, model, pricing, or expiry details.
- Included allowance is checked automatically; the user is warned at 75% and exhaustion. Any purchase or future monetary transaction requires separate confirmation.
- The gateway authoritatively enforces account allowance and idempotently settles only successful provider usage.
- EditorLM credentials and provider credentials remain outside project files, Codex prompts, MCP arguments, and logs.
- Source text is sent externally only as consent-covered normalized chunks from completed sources; project files, paths, summaries, drafts, vectors, and conversations are not hosted.
- Unchanged content is never re-embedded, and a Project Subject change alone does not rebuild vectors.
- Vectors and retrieval metadata remain local in `.editorlm/index.sqlite` and can be deleted and rebuilt.
- Successful batches become durable before later provider batches start, so local interruption resumes from the first incomplete batch.
- `semantic_search_sources` returns compact, current, precisely located source pointers that Codex verifies using normal local file tools.
- The implementation passes billing, privacy, incremental-update, multilingual retrieval, performance, and packaged-installation tests.

## Implemented status-readiness cache

`editorlm_project_status` stores a per-source readiness result in `.editorlm/index.sqlite`, keyed by a versioned SHA-256 signature of the registry processing fields plus the original-source, canonical-text, and optional location-map file stats. Matching signatures avoid repeated full-text reads and location-map parsing during later status checks. Changed registry data or file stats trigger real validation and replace the cached result.

The cache is advisory and status-only. Quote creation and embedding never consult it and always perform authoritative source, text, and location-map validation before any provider call. The table uses the existing SQLite WAL and busy-timeout configuration so overlapping MCP connections do not rely on a single-writer assumption. Tests cover true and false cache entries, signature replacement across two connections, and invalidation after registry, original-source, canonical-text, and location-map changes.

## Implemented installer consent hardening

The Windows installer rejects `/SILENT` and `/VERYSILENT` during `InitializeSetup`, before any installation work begins, because the two usage acknowledgements require an interactive choice. Normal installation still blocks advancement until both boxes are checked and writes the shared consent record only after successful installation. VSIX-only installation retains its equivalent first-run gate. Automated tests verify the early silent-mode rejection remains present.

## Implemented one-time Codex tool approval

The installer or VSIX first-run gate records the user's approval of EditorLM's five local Codex tools and automatically registers them in the user-level Codex configuration. Each tool receives the documented per-tool `approval_mode = "approve"` override, distinct from the `prompt` mode, so later status, embedding, and semantic-search calls do not require separate permission cards. The explicit enable and removal commands remain available for recovery and revocation, and automated tests verify the complete registered tool list and approval configuration.

### Activation-time registration is sequenced before the agent sidebar opens

```typescript
const mcpRegistrationPromise = bridgePromise.then(async (bridge) => {
  await refreshRegisteredMcpRuntime(context);
  await applyInstallationMcpRegistration(context, bridge.registryPath);
});
void mcpRegistrationPromise.then(() => openCodexSidebar());
```

The agent does not open until local runtime installation and automatic MCP registration complete, so it cannot load before EditorLM's tools are registered. Installer activation awaits the same promise before acknowledging success.

If the agent is already active while EditorLM changes or repairs the registration, EditorLM verifies the complete generated section and reloads the window automatically. The next activation sees an unchanged canonical configuration, so this cannot create a reload loop. The recovery command remains available for support diagnostics only; managed guidance never asks an end user to run it.

Managed conversions retain the 120-second private-runtime limit. Conventional OCR of a scanned source has a fifteen-minute private-runtime limit and a sixteen-minute bridge allowance, because a long medical or legal record must finish atomically and publish its review queue before it is reported. EditorLM never retries an interrupted managed operation automatically, because a second OCR invocation could overlap the first operation's project-state updates.

## Implemented universal page-aware indexing upgrade

Page metadata is required for ordinary citation checking, source navigation, legal exhibits, academic references, and medical records alike. It is therefore part of Stage 8's general retrieval contract, not a medical feature.

- Consume Stage 10's typed `pageNumber` location entries for every paginated source.
- Treat a page boundary as a preferred chunk boundary, not a mandatory one. Preserve coherent paragraphs, tables, lists, and entries that continue across adjacent pages when splitting at the page would damage meaning. Normal size limits still apply, and unrelated material must not be joined merely to fill a chunk.
- Add optional typed `pageStart`, `pageEnd`, ordered `pages`, and `pageSpans` metadata to embedding chunks, SQLite records, and semantic results while retaining line ranges and legacy `sourceLocations` for compatibility. `pageSpans` maps each covered page to its canonical line range, so a multi-page chunk remains exactly traceable.
- Use stable identity from source path, covered page/span metadata, chunk ordinal, and text fingerprint; store the source fingerprint separately for source-level staleness checks. Do not assume one page equals one chunk.
- Return exact source path and page metadata from `semantic_search_sources` for every paginated result. Codex still opens the canonical text or original page before relying on the result.
- Increment the local index schema safely. Mark affected existing sources stale and re-embed only chunks whose old vectors cannot be reused with proven text and identity equivalence; explain any one-time allowance impact concisely.

Implemented coverage confirms single- and multi-page semantic units, typed quote/vector round trips, SQLite schema-3 migration, semantic-result compatibility, and exact page-span retrieval. Existing overlap, long-source, stale-source, and incremental-reuse tests remain green. The representative recall release gate and its 95% candidate-page target are consolidated in [Release Readiness](../Operations/Release_Readiness.md); the target is not a promise of exhaustive retrieval.

**Plan 14 identity follow-up — 2026-09-19, local only:** Schema 7 adds source identity/version/revision to indexed occurrences and search results. Renames/restores preserve unchanged vectors and stable chunk IDs; registration publishes path changes and an interrupted publication is retried without provider calls. Status is read-only, including when no index exists. Copies stay separate and stale versions cannot inherit current search eligibility. Evidence and remaining gates are tracked in plan 14.
